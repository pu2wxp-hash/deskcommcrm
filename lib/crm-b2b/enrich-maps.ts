/**
 * Google Maps no enriquecimento das empresas (MP1, D11.2).
 *
 * Roda só para organização com o interruptor ligado (`enriquecimento_config`),
 * só para empresa com a Receita concluída e fora de MEI/empresário individual.
 *
 *   - **Busca** (Text Search Pro): "fantasia (ou razão social sem dígitos) +
 *     município + UF". Sem município e UF na empresa, usa o endereço do contato
 *     principal.
 *   - **Aceite:** município E UF iguais, e (CEP igual OU Jaro-Winkler ≥ 0,88 entre
 *     o nome buscado e o do lugar, sem os sufixos LTDA, ME, MEI, EIRELI, S/A, SA,
 *     EPP, COMERCIO, SERVICOS). Sem aceite: `sem_correspondencia`, nova tentativa
 *     depois de 180 dias.
 *   - **Detalhes** (Place Details Enterprise), só do aceito: site e telefone.
 *   - **Grava** `place_id`, `maps_url`, `website` (se vazio), `phone` (se vazio ou
 *     igual ao da Receita, que costuma ser do contador) e todo achado em
 *     `contatos_extras`. `place_id` de outra empresa: `duplicado`, nada muda.
 *   - **Tetos mensais por SKU** em `enriquecimento_uso` (toda chamada conta, com ou
 *     sem correspondência); no teto a fila da organização para e avisa.
 *   - **Erro da chave** (API não habilitada, chave recusada, cota, rede): a empresa
 *     não muda; o motivo fica em `enriquecimento_config.maps_ultimo_erro` para a
 *     tela dizer o que fazer, e a fila da organização para nesta rodada.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Achado } from "@/lib/crm-b2b/contatos-extras";
import { juntarContatosExtras, lerContatosExtras, telefoneBR, tipoDoTelefone } from "@/lib/crm-b2b/contatos-extras";
import { avisarEnriquecimento, resolverAvisosDeEnriquecimento } from "@/lib/crm-b2b/enriquecimento-avisos";
import type { ContatoPrincipal } from "@/lib/crm-b2b/enriquecimento-ficha";
import {
  colocarTelefonesNaFicha,
  contatoPrincipalDaEmpresa,
  MARCAS_DO_ENRIQUECIMENTO,
  marcarFicha,
} from "@/lib/crm-b2b/enriquecimento-ficha";
import { logger } from "@/lib/logger";
import { lerChaveDeMapas } from "@/lib/mapas/credencial";
import type { DetalhesDoMaps, LugarDoMaps, MotivoDaRecusaDoPlaces, OpcoesDoPlaces, ResultadoDoPlaces } from "@/lib/mapas/places";
import { buscarNoMaps, detalharNoMaps } from "@/lib/mapas/places";

type SB = SupabaseClient;

export const DIAS_PARA_REPETIR_SEM_CORRESPONDENCIA = 180;
/** Erro de uma empresa só (resposta fora da forma): nova tentativa no dia seguinte. */
export const DIAS_PARA_REPETIR_ERRO = 1;
export const SIMILARIDADE_MINIMA = 0.88;
export const EMPRESAS_DO_MAPS_POR_CHAMADA = 10;
export const TETO_PADRAO_TEXT_SEARCH = 4500;
export const TETO_PADRAO_DETAILS = 900;

// ─── MEI ─────────────────────────────────────────────────────────────────────

/**
 * MEI ou empresário individual: só a Receita (a razão social traz o CPF do dono).
 * Pelos dois campos da BrasilAPI: `opcao_pelo_mei` e a natureza jurídica 2135.
 */
export function ehMei(raw: unknown): boolean {
  const r = (raw ?? {}) as { opcao_pelo_mei?: unknown; codigo_natureza_juridica?: unknown };
  return String(r.opcao_pelo_mei) === "true" || String(r.codigo_natureza_juridica) === "2135";
}

// ─── Nomes e similaridade ────────────────────────────────────────────────────

const SUFIXOS = new Set(["LTDA", "ME", "MEI", "EIRELI", "S/A", "SA", "EPP", "COMERCIO", "SERVICOS"]);

function semAcento(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/** Maiúsculas, sem acento nem pontuação (S/A fica inteiro), sem os sufixos societários. */
export function nomeComparavel(nome: string): string {
  const palavras = semAcento(nome)
    .toUpperCase()
    .replace(/\bS\s*\/\s*A\b/g, "S/A")
    .replace(/[^A-Z0-9/ ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .filter((p) => !SUFIXOS.has(p));
  return palavras.join(" ").replace(/\//g, " ").replace(/\s+/g, " ").trim();
}

/** Jaro-Winkler clássico (prefixo até 4, p = 0,1). */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return a.length === 0 ? 0 : 1;
  if (!a || !b) return 0;
  const janela = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const casaA = new Array<boolean>(a.length).fill(false);
  const casaB = new Array<boolean>(b.length).fill(false);
  let iguais = 0;
  for (let i = 0; i < a.length; i++) {
    const de = Math.max(0, i - janela);
    const ate = Math.min(i + janela + 1, b.length);
    for (let j = de; j < ate; j++) {
      if (casaB[j] || a[i] !== b[j]) continue;
      casaA[i] = true;
      casaB[j] = true;
      iguais++;
      break;
    }
  }
  if (iguais === 0) return 0;
  let k = 0;
  let trocas = 0;
  for (let i = 0; i < a.length; i++) {
    if (!casaA[i]) continue;
    while (!casaB[k]) k++;
    if (a[i] !== b[k]) trocas++;
    k++;
  }
  const jaro = (iguais / a.length + iguais / b.length + (iguais - trocas / 2) / iguais) / 3;
  let prefixo = 0;
  while (prefixo < 4 && prefixo < a.length && prefixo < b.length && a[prefixo] === b[prefixo]) prefixo++;
  return jaro + prefixo * 0.1 * (1 - jaro);
}

function lugarComparavel(s: string | null | undefined): string {
  return semAcento(s ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function soDigitos(s: string | null | undefined): string {
  return (s ?? "").replace(/\D/g, "");
}

// ─── Consulta e aceite ───────────────────────────────────────────────────────

export interface AlvoDoMaps {
  nome: string;
  municipio: string;
  uf: string;
  cep: string | null;
}

/** O nome buscado: a fantasia, ou a razão social sem dígitos. */
export function nomeDaBusca(fantasia: string | null | undefined, razao: string | null | undefined): string {
  const f = (fantasia ?? "").trim();
  if (f) return f;
  return (razao ?? "").replace(/\d+/g, " ").replace(/\s+/g, " ").trim();
}

export function consultaDoMaps(alvo: AlvoDoMaps): string {
  return `${alvo.nome} ${alvo.municipio} ${alvo.uf}`.replace(/\s+/g, " ").trim();
}

function componente(l: LugarDoMaps, tipo: string, curto = false): string | null {
  const c = (l.addressComponents ?? []).find((x) => x.types?.includes(tipo));
  return (curto ? c?.shortText : c?.longText) ?? c?.longText ?? c?.shortText ?? null;
}

/** Município E UF iguais, e (CEP igual OU Jaro-Winkler ≥ 0,88). */
export function aceitarLugar(l: LugarDoMaps, alvo: AlvoDoMaps): boolean {
  const municipio = componente(l, "administrative_area_level_2") ?? componente(l, "locality");
  const uf = componente(l, "administrative_area_level_1", true);
  if (lugarComparavel(municipio) !== lugarComparavel(alvo.municipio)) return false;
  if (lugarComparavel(uf) !== lugarComparavel(alvo.uf)) return false;
  const cep = soDigitos(componente(l, "postal_code"));
  if (cep.length === 8 && cep === soDigitos(alvo.cep)) return true;
  return jaroWinkler(nomeComparavel(alvo.nome), nomeComparavel(l.displayName?.text ?? "")) >= SIMILARIDADE_MINIMA;
}

// ─── Execução ────────────────────────────────────────────────────────────────

export interface ClienteDoPlaces {
  buscar(chave: string, consulta: string): Promise<ResultadoDoPlaces<LugarDoMaps[]>>;
  detalhar(chave: string, placeId: string): Promise<ResultadoDoPlaces<DetalhesDoMaps>>;
}

export function clienteDoPlaces(opcoes: OpcoesDoPlaces = {}): ClienteDoPlaces {
  return {
    buscar: (chave, consulta) => buscarNoMaps(chave, consulta, opcoes),
    detalhar: (chave, placeId) => detalharNoMaps(chave, placeId, opcoes),
  };
}

export interface ConfigDoEnriquecimento {
  organization_id: string;
  ligado: boolean;
  teto_text_search: number;
  teto_details: number;
  maps_ultimo_erro: string | null;
}

interface EmpresaDoMaps {
  id: string;
  organization_id: string;
  legal_name: string | null;
  trade_name: string | null;
  city: string | null;
  state: string | null;
  zip_code: string | null;
  phone: string | null;
  website: string | null;
  place_id: string | null;
  contatos_extras: unknown;
  brasilapi_raw: unknown;
}

const COLUNAS_DA_EMPRESA =
  "id, organization_id, legal_name, trade_name, city, state, zip_code, phone, website, place_id, contatos_extras, brasilapi_raw";

export type EstadoDoMaps = "ok" | "sem_correspondencia" | "duplicado" | "erro";

export interface ResultadoDoMaps {
  companyId: string;
  estado: EstadoDoMaps | "teto" | "recusado" | "pulado";
  efeito: boolean;
  chamadas: number;
}

export interface DepsDoMaps {
  places?: ClienteDoPlaces;
  agora?: () => Date;
  /** Lê a chave de mapas (injetável no teste). */
  chave?: (db: SB, org: string) => Promise<string | null>;
}

function mesAtual(agora: Date): string {
  const sp = new Date(agora.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  return `${sp.getFullYear()}-${String(sp.getMonth() + 1).padStart(2, "0")}-01`;
}

async function usoDoMes(db: SB, org: string, agora: Date): Promise<Record<string, number>> {
  const { data } = await db
    .from("enriquecimento_uso")
    .select("sku, quantidade")
    .eq("organization_id", org)
    .eq("mes", mesAtual(agora));
  const uso: Record<string, number> = { text_search_pro: 0, place_details_enterprise: 0 };
  for (const l of (data ?? []) as { sku: string; quantidade: number }[]) uso[l.sku] = l.quantidade;
  return uso;
}

async function reservar(db: SB, org: string, sku: "text_search_pro" | "place_details_enterprise", teto: number): Promise<boolean> {
  const { data, error } = await db.rpc("fn_enriquecimento_reservar_uso", { p_org: org, p_sku: sku, p_teto: teto });
  if (error) {
    logger.warn("enriquecimento: reserva de uso do Google recusada", { organization_id: org, codigo: error.code });
    return false;
  }
  return data === true;
}

async function registrarErroDaChave(db: SB, org: string, motivo: MotivoDaRecusaDoPlaces, detalhe: string | undefined, agora: Date): Promise<void> {
  await db
    .from("enriquecimento_config")
    .update({
      maps_ultimo_erro: motivo,
      maps_ultimo_erro_detalhe: detalhe?.slice(0, 300) ?? null,
      maps_ultimo_erro_em: agora.toISOString(),
    })
    .eq("organization_id", org);
}

async function limparErroDaChave(db: SB, cfg: ConfigDoEnriquecimento): Promise<void> {
  if (!cfg.maps_ultimo_erro) return;
  cfg.maps_ultimo_erro = null;
  await db
    .from("enriquecimento_config")
    .update({ maps_ultimo_erro: null, maps_ultimo_erro_detalhe: null, maps_ultimo_erro_em: null })
    .eq("organization_id", cfg.organization_id);
}

/** As empresas da organização que esperam o Maps, nas três portas: nunca consultada, sem correspondência vencida, erro vencido. */
export async function filaDoMaps(db: SB, org: string, agora: Date, limite: number): Promise<EmpresaDoMaps[]> {
  const dia = 24 * 3600 * 1000;
  const semCorrespondenciaAntes = new Date(agora.getTime() - DIAS_PARA_REPETIR_SEM_CORRESPONDENCIA * dia).toISOString();
  const erroAntes = new Date(agora.getTime() - DIAS_PARA_REPETIR_ERRO * dia).toISOString();
  const portas: Array<(q: ConsultaDoMaps) => ConsultaDoMaps> = [
    (q) => q.is("maps_estado", null),
    (q) => q.eq("maps_estado", "sem_correspondencia").lt("maps_consultado_em", semCorrespondenciaAntes),
    (q) => q.eq("maps_estado", "erro").lt("maps_consultado_em", erroAntes),
  ];
  const saida: EmpresaDoMaps[] = [];
  for (const porta of portas) {
    if (saida.length >= limite) break;
    const base = db
      .from("companies")
      .select(COLUNAS_DA_EMPRESA)
      .eq("organization_id", org)
      .eq("enrichment_status", "completed")
      // MEI e empresário individual ficam fora (D11): pelos dois campos da Receita.
      .or("brasilapi_raw->>opcao_pelo_mei.is.null,brasilapi_raw->>opcao_pelo_mei.neq.true")
      .or("brasilapi_raw->>codigo_natureza_juridica.is.null,brasilapi_raw->>codigo_natureza_juridica.neq.2135") as unknown as ConsultaDoMaps;
    const { data, error } = await porta(base).order("created_at", { ascending: true }).limit(limite - saida.length);
    if (error) {
      logger.warn("enriquecimento: leitura da fila do Maps falhou", { organization_id: org, codigo: error.code });
      break;
    }
    for (const e of (data ?? []) as EmpresaDoMaps[]) if (!ehMei(e.brasilapi_raw)) saida.push(e);
  }
  return saida;
}

/** O pedaço do construtor do PostgREST que a fila usa (o tipo inteiro estoura a profundidade do tsc). */
interface ConsultaDoMaps {
  is(coluna: string, valor: null): ConsultaDoMaps;
  eq(coluna: string, valor: unknown): ConsultaDoMaps;
  lt(coluna: string, valor: unknown): ConsultaDoMaps;
  order(coluna: string, opcoes: { ascending: boolean }): ConsultaDoMaps;
  limit(n: number): PromiseLike<{ data: unknown; error: { code?: string } | null }>;
}

async function gravarEstado(db: SB, e: EmpresaDoMaps, estado: EstadoDoMaps, agora: Date, extra: Record<string, unknown> = {}): Promise<{ code?: string } | null> {
  const { error } = await db
    .from("companies")
    .update({ maps_estado: estado, maps_consultado_em: agora.toISOString(), ...extra })
    .eq("organization_id", e.organization_id)
    .eq("id", e.id);
  return error;
}

/** Os achados do Maps: o site e o telefone (celular ou fixo pelo número). */
function achadosDoMaps(d: DetalhesDoMaps): Achado[] {
  const achados: Achado[] = [];
  if (d.website) achados.push({ tipo: "site", valor: d.website, origem: "maps" });
  const e164 = telefoneBR(d.telefone);
  if (e164) achados.push({ tipo: tipoDoTelefone(e164) ?? "fixo", valor: e164, origem: "maps" });
  return achados;
}

/** As marcações `enr:` que dependem do estado final da empresa. */
export async function marcarPeloEstado(
  db: SB,
  org: string,
  principal: ContatoPrincipal | null,
  estado: { comSite: boolean; noMaps: boolean | null; contatosExtras: unknown },
): Promise<void> {
  if (!principal) return;
  const adicionar: string[] = [];
  const remover: string[] = [];
  if (estado.comSite) adicionar.push(MARCAS_DO_ENRIQUECIMENTO.comSite);
  if (estado.noMaps === true) adicionar.push(MARCAS_DO_ENRIQUECIMENTO.noMaps);
  if (estado.noMaps === false) remover.push(MARCAS_DO_ENRIQUECIMENTO.noMaps);
  if (lerContatosExtras(estado.contatosExtras).some((i) => i.tipo === "whatsapp")) adicionar.push(MARCAS_DO_ENRIQUECIMENTO.comWhatsapp);
  if (adicionar.length > 0 || remover.length > 0) await marcarFicha(db, org, principal.id, adicionar, remover);
}

/** O Maps de UMA empresa. A chave já foi lida; os tetos, conferidos pelo chamador. */
export async function mapsDaEmpresa(
  db: SB,
  cfg: ConfigDoEnriquecimento,
  e: EmpresaDoMaps,
  chave: string,
  places: ClienteDoPlaces,
  agora: Date,
): Promise<ResultadoDoMaps> {
  const resultado: ResultadoDoMaps = { companyId: e.id, estado: "pulado", efeito: false, chamadas: 0 };
  const org = e.organization_id;
  const principal = await contatoPrincipalDaEmpresa(db, org, e.id);

  let municipio = e.city?.trim() ?? "";
  let uf = e.state?.trim() ?? "";
  let cep = e.zip_code;
  if ((!municipio || !uf) && principal) {
    const { data } = await db.from("contacts").select("city, state, zip_code").eq("organization_id", org).eq("id", principal.id).maybeSingle();
    const end = data as { city: string | null; state: string | null; zip_code: string | null } | null;
    if (end?.city && end.state) {
      municipio = end.city.trim();
      uf = end.state.trim();
      cep = end.zip_code;
    }
  }
  const nome = nomeDaBusca(e.trade_name, e.legal_name);
  if (!municipio || !uf || !nome) {
    // Sem município e UF não há aceite possível: sem gastar chamada.
    await gravarEstado(db, e, "sem_correspondencia", agora);
    await marcarPeloEstado(db, org, principal, { comSite: !!e.website, noMaps: true, contatosExtras: e.contatos_extras });
    resultado.estado = "sem_correspondencia";
    resultado.efeito = true;
    return resultado;
  }
  const alvo: AlvoDoMaps = { nome, municipio, uf, cep };

  if (!(await reservar(db, org, "text_search_pro", cfg.teto_text_search))) {
    resultado.estado = "teto";
    return resultado;
  }
  resultado.chamadas += 1;
  const busca = await places.buscar(chave, consultaDoMaps(alvo));
  if (!busca.ok) {
    if (busca.motivo === "desconhecido") {
      await gravarEstado(db, e, "erro", agora);
      resultado.estado = "erro";
      return resultado;
    }
    await registrarErroDaChave(db, org, busca.motivo, busca.detalhe, agora);
    resultado.estado = "recusado";
    return resultado;
  }
  await limparErroDaChave(db, cfg);

  const lugar = busca.dados.find((l) => aceitarLugar(l, alvo));
  if (!lugar) {
    await gravarEstado(db, e, "sem_correspondencia", agora);
    await marcarPeloEstado(db, org, principal, { comSite: !!e.website, noMaps: true, contatosExtras: e.contatos_extras });
    resultado.estado = "sem_correspondencia";
    resultado.efeito = true;
    return resultado;
  }

  // Colisão: o lugar já é de outra empresa desta organização — nada muda além do estado.
  const { data: dono } = await db
    .from("companies")
    .select("id")
    .eq("organization_id", org)
    .eq("place_id", lugar.id)
    .neq("id", e.id)
    .limit(1);
  if ((dono ?? []).length > 0) {
    await gravarEstado(db, e, "duplicado", agora);
    resultado.estado = "duplicado";
    resultado.efeito = true;
    return resultado;
  }

  if (!(await reservar(db, org, "place_details_enterprise", cfg.teto_details))) {
    resultado.estado = "teto";
    return resultado;
  }
  resultado.chamadas += 1;
  const det = await places.detalhar(chave, lugar.id);
  if (!det.ok) {
    if (det.motivo === "desconhecido") {
      await gravarEstado(db, e, "erro", agora);
      resultado.estado = "erro";
      return resultado;
    }
    await registrarErroDaChave(db, org, det.motivo, det.detalhe, agora);
    resultado.estado = "recusado";
    return resultado;
  }

  const achados = achadosDoMaps(det.dados);
  const extras = juntarContatosExtras(e.contatos_extras, achados, agora);
  const foneDoMaps = telefoneBR(det.dados.telefone);
  const foneDaReceita = telefoneBR((e.brasilapi_raw as { ddd_telefone_1?: string } | null)?.ddd_telefone_1 ?? null);
  const foneAtual = e.phone?.trim() ? telefoneBR(e.phone) ?? e.phone.trim() : null;
  // O telefone da Receita costuma ser do contador: o do Maps o substitui.
  const trocaFone = !!foneDoMaps && (!foneAtual || (!!foneDaReceita && foneAtual === foneDaReceita));
  const site = det.dados.website ? extras.lista.find((i) => (i as { tipo?: string; origem?: string }).tipo === "site") : undefined;
  const websiteNovo = !e.website?.trim() && det.dados.website ? ((site as { valor?: string } | undefined)?.valor ?? det.dados.website) : null;

  const erro = await gravarEstado(db, e, "ok", agora, {
    place_id: lugar.id,
    maps_url: lugar.googleMapsUri ?? null,
    ...(websiteNovo ? { website: websiteNovo } : {}),
    ...(trocaFone ? { phone: foneDoMaps } : {}),
    ...(extras.mudou ? { contatos_extras: extras.lista } : {}),
  });
  if (erro) {
    if (erro.code === "23505") {
      await gravarEstado(db, e, "duplicado", agora);
      resultado.estado = "duplicado";
      resultado.efeito = true;
      return resultado;
    }
    logger.warn("enriquecimento: gravação do Maps recusada", { organization_id: org, company_id: e.id, codigo: erro.code });
    return resultado;
  }
  resultado.estado = "ok";
  resultado.efeito = true;

  const website = websiteNovo ?? e.website;
  await marcarPeloEstado(db, org, principal, { comSite: !!website?.trim(), noMaps: false, contatosExtras: extras.lista });
  // Sem site, a leitura do site não vai rodar: o telefone do Maps já vai para a ficha.
  // Com site, a ficha espera a leitura do site (o WhatsApp do site vence o celular do Maps).
  if (!website?.trim() && principal) {
    await colocarTelefonesNaFicha(db, org, principal, lerContatosExtras(extras.lista));
  }
  return resultado;
}

/** A fila do Maps de UMA organização, até `limite` empresas. */
export async function rodarMapsDaOrganizacao(
  db: SB,
  cfg: ConfigDoEnriquecimento,
  deps: DepsDoMaps & { limite?: number; prazo: number },
): Promise<ResultadoDoMaps[]> {
  const agora = deps.agora ?? (() => new Date());
  const org = cfg.organization_id;
  const saida: ResultadoDoMaps[] = [];
  const uso = await usoDoMes(db, org, agora());
  if (uso.text_search_pro! >= cfg.teto_text_search) {
    await avisarEnriquecimento(db, org, { tipo: "teto_text_search", teto: cfg.teto_text_search });
    return saida;
  }
  if (uso.place_details_enterprise! >= cfg.teto_details) {
    await avisarEnriquecimento(db, org, { tipo: "teto_details", teto: cfg.teto_details });
    return saida;
  }
  const fila = await filaDoMaps(db, org, agora(), deps.limite ?? EMPRESAS_DO_MAPS_POR_CHAMADA);
  if (fila.length === 0) return saida;
  const chave = await (deps.chave ?? lerChaveDeMapas)(db, org);
  if (!chave) return saida;
  const places = deps.places ?? clienteDoPlaces();
  for (const e of fila) {
    if (agora().getTime() >= deps.prazo) break;
    const r = await mapsDaEmpresa(db, cfg, e, chave, places, agora());
    saida.push(r);
    if (r.estado === "teto") {
      const usoAgora = await usoDoMes(db, org, agora());
      const tipo = usoAgora.text_search_pro! >= cfg.teto_text_search ? "teto_text_search" : "teto_details";
      await avisarEnriquecimento(db, org, { tipo, teto: tipo === "teto_text_search" ? cfg.teto_text_search : cfg.teto_details });
      break;
    }
    if (r.estado === "recusado") break;
  }
  if (saida.some((r) => r.chamadas > 0 && r.estado !== "teto" && r.estado !== "recusado")) {
    // Chamou e não bateu no teto: um aviso de teto aberto de mês passado já não vale.
    const usoAgora = await usoDoMes(db, org, agora());
    const resolver: Array<"teto_text_search" | "teto_details"> = [];
    if (usoAgora.text_search_pro! < cfg.teto_text_search) resolver.push("teto_text_search");
    if (usoAgora.place_details_enterprise! < cfg.teto_details) resolver.push("teto_details");
    await resolverAvisosDeEnriquecimento(db, org, resolver);
  }
  return saida;
}
