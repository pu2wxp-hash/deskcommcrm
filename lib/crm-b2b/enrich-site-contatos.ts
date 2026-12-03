/**
 * Contatos do site no enriquecimento das empresas (MP1, D11.3).
 *
 * Roda só para organização com o interruptor ligado, para empresa com `website`,
 * fora de MEI/empresário individual, cuja Receita já saiu da fila, e que não foi
 * lida nos últimos 180 dias. No máximo 3 empresas por chamada do cron.
 *
 *   - **Leitura segura:** `lerPaginaDoSite` (`lib/prospecting/site-fetch.ts`): guarda
 *     de SSRF com IP preso ao socket a cada salto, até 5 redirecionamentos, só
 *     portas 80/443, só `text/html`, 200 KB descomprimidos, 8 s, sem cookies.
 *   - **Páginas:** a inicial e até 2 de contato achadas nela (links com "contato",
 *     "fale" ou "atendimento", no mesmo site). O `robots.txt` é respeitado.
 *   - **Colhe:** e-mails do domínio do site (e de provedores comuns quando vêm
 *     num `mailto:`), links de WhatsApp, links `tel:` e números brasileiros com DDD
 *     no texto.
 *   - **Grava:** `email` se vazio (contato@, vendas@, comercial@, atendimento@ do
 *     domínio primeiro), `phone` se vazio (WhatsApp, celular, fixo) e TODO achado em
 *     `contatos_extras`. Depois põe os números de Maps e site na ficha do contato
 *     principal (D11.4) — é aqui, e não no Maps, porque o WhatsApp do site vence o
 *     celular do Maps.
 *
 * Leitura que falhou pela rede volta no dia seguinte; site recusado pela guarda ou
 * pelo `robots.txt` só depois de 180 dias, como o lido.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Achado } from "@/lib/crm-b2b/contatos-extras";
import { juntarContatosExtras, lerContatosExtras, normalizarValor, telefoneBR, tipoDoTelefone } from "@/lib/crm-b2b/contatos-extras";
import { ehMei, marcarPeloEstado } from "@/lib/crm-b2b/enrich-maps";
import { colocarTelefonesNaFicha, contatoPrincipalDaEmpresa } from "@/lib/crm-b2b/enriquecimento-ficha";
import { logger } from "@/lib/logger";
import type { PaginaDoSite, VerificadorDeHost } from "@/lib/prospecting/site-fetch";
import { lerPaginaDoSite, textoVisivel } from "@/lib/prospecting/site-fetch";

type SB = SupabaseClient;

export const DIAS_PARA_RELER_O_SITE = 180;
export const DIAS_PARA_REPETIR_SITE_FORA_DO_AR = 1;
export const EMPRESAS_DO_SITE_POR_CHAMADA = 3;
export const PAGINAS_DE_CONTATO = 2;
/** Teto de achados por site: uma página de catálogo cheia de números não enche a lista sozinha. */
export const ACHADOS_POR_SITE = 15;

export const PROVEDORES_COMUNS = [
  "gmail.com",
  "hotmail.com",
  "hotmail.com.br",
  "outlook.com",
  "outlook.com.br",
  "live.com",
  "yahoo.com",
  "yahoo.com.br",
  "uol.com.br",
  "bol.com.br",
  "terra.com.br",
] as const;

const PREFIXOS_PREFERIDOS = ["contato", "vendas", "comercial", "atendimento"] as const;

// ─── Extração (pura) ─────────────────────────────────────────────────────────

function decodificarEntidades(s: string): string {
  return s
    .replace(/&amp;/gi, "&")
    .replace(/&#64;|&commat;/gi, "@")
    .replace(/&#46;|&period;/gi, ".")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

/** Os `<a href>` da página: o destino (com entidades resolvidas) e o texto do link. */
export function linksDaPagina(html: string): Array<{ href: string; texto: string }> {
  const saida: Array<{ href: string; texto: string }> = [];
  const re = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null && saida.length < 2000) {
    const href = decodificarEntidades((m[1] ?? m[2] ?? m[3] ?? "").trim());
    const texto = (m[4] ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    if (href) saida.push({ href, texto });
  }
  return saida;
}

function hostDoSite(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** O domínio do e-mail é o do site (ou o site é um subdomínio dele, como `loja.empresa.com.br`). */
export function emailDoDominio(email: string, host: string): boolean {
  const dominio = email.split("@")[1]?.toLowerCase().replace(/^www\./, "") ?? "";
  if (!dominio) return false;
  return dominio === host || host.endsWith(`.${dominio}`) || dominio.endsWith(`.${host}`);
}

function semAcento(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/** Até `limite` páginas de contato do mesmo site, achadas nos links da página. */
export function paginasDeContato(html: string, base: string, limite = PAGINAS_DE_CONTATO): string[] {
  const host = hostDoSite(base);
  if (!host) return [];
  const inicio = new URL(base);
  inicio.hash = "";
  const saida: string[] = [];
  for (const { href, texto } of linksDaPagina(html)) {
    if (saida.length >= limite) break;
    const alvo = semAcento(`${href} ${texto}`).toLowerCase();
    if (!/contato|fale|atendimento/.test(alvo)) continue;
    let u: URL;
    try {
      u = new URL(href, base);
    } catch {
      continue;
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") continue;
    if (hostDoSite(u.href) !== host) continue;
    u.hash = "";
    if (u.href === inicio.href || saida.includes(u.href)) continue;
    saida.push(u.href);
  }
  return saida;
}

/** O número de um link de WhatsApp (`wa.me/…`, `api.whatsapp.com/send?phone=…`, `whatsapp://send?phone=…`). */
export function numeroDoWhatsapp(href: string): string | null {
  const h = href.trim();
  let m = /^(?:https?:\/\/)?(?:www\.)?wa\.me\/\+?([0-9]{10,15})(?:[/?#]|$)/i.exec(h);
  if (m) return m[1]!;
  m = /^(?:https?:\/\/)?(?:api|web)\.whatsapp\.com\/send\/?\?(?:[^#]*&)?phone=\+?([0-9]{10,15})/i.exec(h);
  if (m) return m[1]!;
  m = /^whatsapp:\/\/send\/?\?(?:[^#]*&)?phone=\+?([0-9]{10,15})/i.exec(h);
  if (m) return m[1]!;
  return null;
}

/**
 * Números brasileiros com DDD no texto: `(11) 99999-9999`, `11 3333-4444`,
 * `+55 11 …`. Pede um separador ou parênteses depois do DDD — uma sequência de
 * dígitos colados (CNPJ, código de produto) não vira telefone.
 */
const NUMERO_NO_TEXTO =
  /(?<![\d])(?:\+?\s?55[\s.-]?)?(?:\(\s?0?([1-9][0-9])\s?\)\s?|0?([1-9][0-9])[\s.-]+)(9\s?[0-9]{4}|[2-5][0-9]{3})[\s.-]?([0-9]{4})(?![\d])/g;

export function numerosNoTexto(texto: string): string[] {
  const saida: string[] = [];
  for (const m of texto.matchAll(NUMERO_NO_TEXTO)) {
    const ddd = m[1] ?? m[2];
    const e164 = telefoneBR(`${ddd}${m[3]!.replace(/\s/g, "")}${m[4]}`);
    if (e164) saida.push(e164);
  }
  return saida;
}

const EMAIL_NO_TEXTO = /[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;

/** Os contatos de UMA página (sem limite; o chamador corta). */
export function extrairContatos(html: string, urlDaPagina: string): Achado[] {
  const host = hostDoSite(urlDaPagina);
  if (!host) return [];
  const achados: Achado[] = [];
  const add = (tipo: Achado["tipo"], valor: string | null) => {
    if (valor) achados.push({ tipo, valor, origem: "site" });
  };

  for (const { href } of linksDaPagina(html)) {
    const minusculo = href.toLowerCase();
    if (minusculo.startsWith("mailto:")) {
      let destino = href.slice(7).split("?")[0] ?? "";
      try {
        destino = decodeURIComponent(destino);
      } catch {
        /* mantém o cru */
      }
      for (const parte of destino.split(",")) {
        const email = normalizarValor("email", parte);
        if (!email) continue;
        const dominio = email.split("@")[1]!;
        if (emailDoDominio(email, host) || (PROVEDORES_COMUNS as readonly string[]).includes(dominio)) add("email", email);
      }
      continue;
    }
    if (minusculo.startsWith("tel:")) {
      const e164 = telefoneBR(decodeURIComponent(href.slice(4)).replace(/[^\d+]/g, ""));
      if (e164) add(tipoDoTelefone(e164) ?? "fixo", e164);
      continue;
    }
    const wa = numeroDoWhatsapp(href);
    if (wa) add("whatsapp", telefoneBR(wa));
  }

  const texto = textoVisivel(html);
  for (const m of texto.match(EMAIL_NO_TEXTO) ?? []) {
    const email = normalizarValor("email", m);
    if (email && emailDoDominio(email, host)) add("email", email);
  }
  for (const e164 of numerosNoTexto(texto)) add(tipoDoTelefone(e164) ?? "fixo", e164);
  return achados;
}

/** Sem repetição por (tipo, valor), na ordem achada, até o teto por site. */
function semRepetir(achados: readonly Achado[], teto = ACHADOS_POR_SITE): Achado[] {
  const vistos = new Set<string>();
  const saida: Achado[] = [];
  for (const a of achados) {
    const chave = `${a.tipo}|${a.valor}`;
    if (vistos.has(chave)) continue;
    // O mesmo número achado como WhatsApp e como telefone comum fica só como WhatsApp.
    if (a.tipo !== "whatsapp" && a.tipo !== "email" && vistos.has(`whatsapp|${a.valor}`)) continue;
    vistos.add(chave);
    saida.push(a);
    if (saida.length >= teto) break;
  }
  return saida;
}

/** O e-mail que vai para `companies.email`: contato@, vendas@, comercial@, atendimento@ do domínio primeiro. */
export function melhorEmail(achados: readonly Achado[], host: string): string | null {
  const emails = achados.filter((a) => a.tipo === "email").map((a) => a.valor);
  for (const prefixo of PREFIXOS_PREFERIDOS) {
    const e = emails.find((x) => x.startsWith(`${prefixo}@`) && emailDoDominio(x, host));
    if (e) return e;
  }
  return emails.find((x) => emailDoDominio(x, host)) ?? emails[0] ?? null;
}

/** O telefone que vai para `companies.phone`: WhatsApp, depois celular, depois fixo. */
export function melhorTelefone(achados: readonly Achado[]): string | null {
  for (const tipo of ["whatsapp", "celular", "fixo"] as const) {
    const a = achados.find((x) => x.tipo === tipo);
    if (a) return a.valor;
  }
  return null;
}

// ─── robots.txt ──────────────────────────────────────────────────────────────

interface RegraDoRobots {
  permitir: boolean;
  caminho: string;
}

/** As regras do grupo `User-agent: *` (não temos nome próprio de robô). */
export function regrasDoRobots(texto: string): RegraDoRobots[] {
  const regras: RegraDoRobots[] = [];
  let agentes: string[] = [];
  let lendoAgentes = false;
  let doGrupo = false;
  for (const linhaCrua of texto.split(/\r?\n/)) {
    const linha = linhaCrua.replace(/#.*$/, "").trim();
    if (!linha) continue;
    const m = /^([a-z-]+)\s*:\s*(.*)$/i.exec(linha);
    if (!m) continue;
    const campo = m[1]!.toLowerCase();
    const valor = m[2]!.trim();
    if (campo === "user-agent") {
      if (!lendoAgentes) agentes = [];
      agentes.push(valor.toLowerCase());
      lendoAgentes = true;
      doGrupo = agentes.includes("*");
      continue;
    }
    lendoAgentes = false;
    if (!doGrupo) continue;
    if (campo === "disallow" && valor) regras.push({ permitir: false, caminho: valor });
    if (campo === "allow" && valor) regras.push({ permitir: true, caminho: valor });
  }
  return regras;
}

function casaRegra(caminho: string, regra: string): boolean {
  const fim = regra.endsWith("$");
  const corpo = (fim ? regra.slice(0, -1) : regra).split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${corpo}${fim ? "$" : ""}`).test(caminho);
}

/** A regra mais longa que casa decide; empate, vence a que permite. Sem regra, permitido. */
export function robotsPermite(regras: readonly RegraDoRobots[], url: string): boolean {
  let caminho: string;
  try {
    const u = new URL(url);
    caminho = `${u.pathname}${u.search}`;
  } catch {
    return false;
  }
  let melhor: RegraDoRobots | null = null;
  for (const r of regras) {
    if (!casaRegra(caminho, r.caminho)) continue;
    if (!melhor || r.caminho.length > melhor.caminho.length || (r.caminho.length === melhor.caminho.length && r.permitir)) melhor = r;
  }
  return melhor ? melhor.permitir : true;
}

// ─── A rodada ────────────────────────────────────────────────────────────────

interface EmpresaDoSite {
  id: string;
  organization_id: string;
  website: string | null;
  phone: string | null;
  email: string | null;
  contatos_extras: unknown;
  brasilapi_raw: unknown;
  maps_estado: string | null;
}

const COLUNAS = "id, organization_id, website, phone, email, contatos_extras, brasilapi_raw, maps_estado";

export interface LeitorDeSite {
  ler(url: string, tiposAceitos?: readonly string[]): Promise<PaginaDoSite>;
}

export function leitorDeSite(opcoes: { fetchFn?: typeof fetch; verificar?: VerificadorDeHost } = {}): LeitorDeSite {
  return {
    ler: (url, tiposAceitos) => lerPaginaDoSite(url, { ...opcoes, ...(tiposAceitos ? { tiposAceitos } : {}) }),
  };
}

export type EstadoDoSite = "lido" | "sem_contato" | "robots" | "bloqueado" | "fora_do_ar";

export interface ResultadoDoSite {
  companyId: string;
  estado: EstadoDoSite;
  /** Gravou algo na empresa (e-mail, telefone ou contato novo). */
  efeito: boolean;
  email: boolean;
  telefone: boolean;
  novos: number;
  paginas: number;
}

/** O pedaço do construtor do PostgREST que a fila usa (o tipo inteiro estoura a profundidade do tsc). */
interface ConsultaDoSite {
  is(coluna: string, valor: null): ConsultaDoSite;
  lt(coluna: string, valor: unknown): ConsultaDoSite;
  order(coluna: string, opcoes: { ascending: boolean; nullsFirst?: boolean }): ConsultaDoSite;
  limit(n: number): PromiseLike<{ data: unknown; error: { code?: string } | null }>;
}

/** As empresas da organização que esperam a leitura do site: nunca lidas primeiro, depois as vencidas. */
export async function filaDoSite(db: SB, org: string, agora: Date, limite: number): Promise<EmpresaDoSite[]> {
  const antes = new Date(agora.getTime() - DIAS_PARA_RELER_O_SITE * 24 * 3600 * 1000).toISOString();
  const portas: Array<(q: ConsultaDoSite) => ConsultaDoSite> = [
    (q) => q.is("site_consultado_em", null),
    (q) => q.lt("site_consultado_em", antes),
  ];
  const saida: EmpresaDoSite[] = [];
  for (const porta of portas) {
    if (saida.length >= limite) break;
    const base = db
      .from("companies")
      .select(COLUNAS)
      .eq("organization_id", org)
      .not("website", "is", null)
      .neq("website", "")
      // A Receita decide se é MEI: enquanto ela não sai da fila, o site espera.
      .not("enrichment_status", "in", "(pending,processing)")
      .or("brasilapi_raw->>opcao_pelo_mei.is.null,brasilapi_raw->>opcao_pelo_mei.neq.true")
      .or("brasilapi_raw->>codigo_natureza_juridica.is.null,brasilapi_raw->>codigo_natureza_juridica.neq.2135") as unknown as ConsultaDoSite;
    const { data, error } = await porta(base).order("created_at", { ascending: true }).limit(limite - saida.length);
    if (error) {
      logger.warn("enriquecimento: leitura da fila do site falhou", { organization_id: org, codigo: error.code });
      break;
    }
    for (const e of (data ?? []) as EmpresaDoSite[]) if (!ehMei(e.brasilapi_raw) && !saida.some((x) => x.id === e.id)) saida.push(e);
  }
  return saida;
}

function urlDoSite(website: string): string | null {
  const v = website.trim();
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.href;
  } catch {
    return null;
  }
}

async function gravarConsulta(db: SB, e: EmpresaDoSite, quando: Date, extra: Record<string, unknown> = {}): Promise<{ code?: string } | null> {
  const { error } = await db
    .from("companies")
    .update({ site_consultado_em: quando.toISOString(), ...extra })
    .eq("organization_id", e.organization_id)
    .eq("id", e.id);
  return error;
}

/** Os números de Maps e site da empresa vão para a ficha do contato principal (D11.4). */
async function fichaDaEmpresa(db: SB, e: EmpresaDoSite, contatosExtras: unknown): Promise<void> {
  const principal = await contatoPrincipalDaEmpresa(db, e.organization_id, e.id);
  if (!principal) return;
  await colocarTelefonesNaFicha(db, e.organization_id, principal, lerContatosExtras(contatosExtras));
  await marcarPeloEstado(db, e.organization_id, principal, { comSite: true, noMaps: null, contatosExtras });
}

/** A leitura do site de UMA empresa. */
export async function siteDaEmpresa(db: SB, e: EmpresaDoSite, leitor: LeitorDeSite, agora: Date): Promise<ResultadoDoSite> {
  const r: ResultadoDoSite = { companyId: e.id, estado: "bloqueado", efeito: false, email: false, telefone: false, novos: 0, paginas: 0 };
  const inicio = e.website ? urlDoSite(e.website) : null;
  if (!inicio) {
    await gravarConsulta(db, e, agora);
    return r;
  }

  // robots.txt: ausente, fora do ar ou de outro tipo = sem regras.
  const robotsUrl = new URL("/robots.txt", inicio).href;
  const robots = await leitor.ler(robotsUrl, ["text/plain"]);
  if (!robots.ok && robots.motivo === "bloqueada") {
    await gravarConsulta(db, e, agora);
    await fichaDaEmpresa(db, e, e.contatos_extras);
    return r;
  }
  const regras = robots.ok ? regrasDoRobots(robots.html) : [];
  if (!robotsPermite(regras, inicio)) {
    r.estado = "robots";
    await gravarConsulta(db, e, agora);
    await fichaDaEmpresa(db, e, e.contatos_extras);
    return r;
  }

  const home = await leitor.ler(inicio);
  if (!home.ok) {
    r.estado = home.motivo === "bloqueada" || home.motivo === "tipo" ? "bloqueado" : "fora_do_ar";
    // Fora do ar volta no dia seguinte; recusado pela guarda, só depois de 180 dias.
    const quando =
      r.estado === "fora_do_ar"
        ? new Date(agora.getTime() - (DIAS_PARA_RELER_O_SITE - DIAS_PARA_REPETIR_SITE_FORA_DO_AR) * 24 * 3600 * 1000)
        : agora;
    await gravarConsulta(db, e, quando);
    await fichaDaEmpresa(db, e, e.contatos_extras);
    return r;
  }
  r.paginas = 1;
  const achados: Achado[] = extrairContatos(home.html, home.finalUrl);
  for (const pagina of paginasDeContato(home.html, home.finalUrl)) {
    if (!robotsPermite(regras, pagina)) continue;
    const p = await leitor.ler(pagina);
    if (!p.ok) continue;
    r.paginas += 1;
    achados.push(...extrairContatos(p.html, p.finalUrl));
  }
  const host = hostDoSite(home.finalUrl) ?? hostDoSite(inicio) ?? "";
  const colhidos = semRepetir(
    achados
      .map((a) => ({ ...a, valor: normalizarValor(a.tipo, a.valor) ?? "" }))
      .filter((a) => a.valor !== ""),
  );

  const extras = juntarContatosExtras(e.contatos_extras, colhidos, agora);
  const email = !e.email?.trim() ? melhorEmail(colhidos, host) : null;
  const telefone = !e.phone?.trim() ? melhorTelefone(colhidos) : null;
  const erro = await gravarConsulta(db, e, agora, {
    ...(email ? { email } : {}),
    ...(telefone ? { phone: telefone } : {}),
    ...(extras.mudou ? { contatos_extras: extras.lista } : {}),
  });
  if (erro) {
    logger.warn("enriquecimento: gravação do site recusada", { organization_id: e.organization_id, company_id: e.id, codigo: erro.code });
    return r;
  }
  r.estado = colhidos.length > 0 ? "lido" : "sem_contato";
  r.email = !!email;
  r.telefone = !!telefone;
  r.novos = extras.novos.length;
  r.efeito = r.email || r.telefone || r.novos > 0;
  await fichaDaEmpresa(db, e, extras.lista);
  return r;
}

/** A fila do site de UMA organização, até `limite` empresas e dentro do prazo. */
export async function rodarSiteDaOrganizacao(
  db: SB,
  org: string,
  deps: { leitor?: LeitorDeSite; agora?: () => Date; limite?: number; prazo: number },
): Promise<ResultadoDoSite[]> {
  const agora = deps.agora ?? (() => new Date());
  const fila = await filaDoSite(db, org, agora(), deps.limite ?? EMPRESAS_DO_SITE_POR_CHAMADA);
  const leitor = deps.leitor ?? leitorDeSite();
  const saida: ResultadoDoSite[] = [];
  for (const e of fila) {
    if (agora().getTime() >= deps.prazo) break;
    saida.push(await siteDaEmpresa(db, e, leitor, agora()));
  }
  return saida;
}
