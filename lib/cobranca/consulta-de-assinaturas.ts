/**
 * CONSULTA DE ASSINATURAS POR OUTRO SISTEMA (F4 §5.2–§5.3).
 *
 * Um sistema parceiro — o que vende um pacote junto com esta instalação — pergunta,
 * com uma chave da INSTALAÇÃO, como está a cobrança de cada empresa. Só leitura: no
 * CRM não há gatilho, fila nem envio; quem pergunta é o parceiro.
 *
 * ── A chave ─────────────────────────────────────────────────────────────────
 * Prefixo próprio (`csa_`), nunca `dsk_`: `dsk_` é chave POR ORGANIZAÇÃO
 * (`api_tokens`), e esta é da instalação inteira. O texto puro aparece uma vez, na
 * tela que a gera. No banco fica só o SHA-256, numa linha própria de
 * `platform_config` — FORA do catálogo de segredos (`lib/instalacao/catalogo.ts`),
 * que cifra e espelha variável de ambiente: hash não se decifra, e esta chave não
 * existe no `.env`. Precedente do segredo da instalação conferido dentro da rota:
 * `/api/v1/tenants/provision`.
 *
 * ── Três estados ────────────────────────────────────────────────────────────
 * - linha ausente → `nunca`: a rota responde 404 (para quem não ligou, ela não existe);
 * - linha com o hash → `ligada`;
 * - "Desligar" troca o hash pela marca `desligada` → a rota responde 401. É a leitura
 *   que concilia a §5.3 ("sem chave configurada, 404") com a §5.2 e o critério 222
 *   ("Desligar … a rota passa a responder 401"): o hash é apagado nos dois casos, e a
 *   marca diz que já houve chave.
 *
 * ── O cursor ────────────────────────────────────────────────────────────────
 * `<carga em base64url>.<HMAC-SHA256 em hex>`, a carga é `atualizado_em|id` — a ordem
 * do "desde". Mesmo molde de `lib/extensions/eventos-do-modulo.ts`, com contexto
 * próprio derivado de `INTERNAL_SECRET`.
 *
 * Nunca vai na resposta: e-mail, CPF/CNPJ, dado do provedor de cobrança, preço.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

export const PREFIXO_DA_CHAVE = "csa_";
/** Linhas de `platform_config` deste recurso. Formato da CHECK: `^[A-Z][A-Z0-9_]{2,63}$`. */
export const LINHA_DO_HASH = "CONSULTA_ASSINATURAS_CHAVE_SHA256";
export const LINHA_DO_PROVEDOR = "CONSULTA_ASSINATURAS_PROVEDOR";
export const LINHA_DA_ULTIMA = "CONSULTA_ASSINATURAS_ULTIMA";
export const MARCA_DESLIGADA = "desligada";

export const LIMITE_PADRAO = 100;
export const LIMITE_MAXIMO = 200;
export const IDS_POR_CONFERENCIA = 200;
/** A situação ("última consulta recebida") é gravada no máximo uma vez por minuto. */
const INTERVALO_DA_SITUACAO_MS = 60_000;

const FORMATO_DA_CHAVE = /^csa_[A-Za-z0-9_-]{43}$/;
const FORMATO_DO_HASH = /^[0-9a-f]{64}$/;
const FORMATO_DO_PROVEDOR = /^custom:[a-z0-9-]{2,40}$/;
const FORMATO_DO_CURSOR = /^[A-Za-z0-9_-]{20,200}\.[0-9a-f]{64}$/;
const CONTEXTO_DO_CURSOR = "parceiro-assinaturas-cursor:v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ─── a chave ────────────────────────────────────────────────────────────────

export function gerarChave(): { texto: string; hash: string } {
  const texto = `${PREFIXO_DA_CHAVE}${randomBytes(32).toString("base64url")}`;
  return { texto, hash: hashDaChave(texto) };
}

export function hashDaChave(texto: string): string {
  return createHash("sha256").update(texto, "utf8").digest("hex");
}

/** Compara pelo hash, em tempo constante. Chave fora do formato nunca autentica. */
export function chaveConfere(recebida: string | null, hashGuardado: string): boolean {
  if (recebida === null || !FORMATO_DA_CHAVE.test(recebida) || !FORMATO_DO_HASH.test(hashGuardado)) return false;
  const a = Buffer.from(hashDaChave(recebida), "hex");
  const b = Buffer.from(hashGuardado, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * A chave veio na query string? Nome de parâmetro de credencial, ou qualquer valor
 * com o nosso prefixo. A rota responde 400 ANTES de autenticar: uma chave em URL
 * vaza em log de proxy e de CDN, e conferi-la seria aceitar o vazamento.
 */
export function chaveNaQuery(params: URLSearchParams): boolean {
  const nomes = new Set(["key", "api_key", "apikey", "token", "access_token", "chave", "authorization", "bearer"]);
  for (const [nome, valor] of params) {
    if (nomes.has(nome.toLowerCase())) return true;
    if (valor.startsWith(PREFIXO_DA_CHAVE)) return true;
  }
  return false;
}

// ─── a configuração ─────────────────────────────────────────────────────────

export interface SituacaoDaConsulta {
  readonly em: string;
  readonly quantidade: number;
}

export interface ConfiguracaoDaConsulta {
  readonly estado: "nunca" | "desligada" | "ligada";
  /** Só com `ligada`. Nunca vai à tela nem a log. */
  readonly hash: string | null;
  readonly provedor: string | null;
  readonly ultima: SituacaoDaConsulta | null;
}

function lerSituacao(valor: string | null | undefined): SituacaoDaConsulta | null {
  if (!valor) return null;
  try {
    const v = JSON.parse(valor) as { em?: unknown; quantidade?: unknown };
    if (typeof v.em !== "string" || Number.isNaN(Date.parse(v.em))) return null;
    const quantidade = typeof v.quantidade === "number" && Number.isSafeInteger(v.quantidade) ? v.quantidade : 0;
    return { em: v.em, quantidade };
  } catch {
    return null;
  }
}

/** LANÇA se o banco não responder: a rota responde 503, a tela mostra o erro. */
export async function lerConfiguracao(admin: SupabaseClient): Promise<ConfiguracaoDaConsulta> {
  const { data, error } = await admin
    .from("platform_config")
    .select("chave, valor")
    .in("chave", [LINHA_DO_HASH, LINHA_DO_PROVEDOR, LINHA_DA_ULTIMA]);
  if (error) throw new Error(`consulta_de_assinaturas: configuração ilegível (${error.code ?? "sem_codigo"})`);
  const valor = new Map(((data ?? []) as Array<{ chave: string; valor: string | null }>).map((l) => [l.chave, l.valor]));
  const linhaDoHash = valor.get(LINHA_DO_HASH);
  const hash = typeof linhaDoHash === "string" && FORMATO_DO_HASH.test(linhaDoHash) ? linhaDoHash : null;
  const provedor = valor.get(LINHA_DO_PROVEDOR) ?? null;
  return {
    estado: !valor.has(LINHA_DO_HASH) ? "nunca" : hash ? "ligada" : "desligada",
    hash,
    provedor: provedor !== null && FORMATO_DO_PROVEDOR.test(provedor) ? provedor : null,
    ultima: lerSituacao(valor.get(LINHA_DA_ULTIMA)),
  };
}

async function gravarLinha(admin: SupabaseClient, chave: string, valor: string, ator: string | null): Promise<boolean> {
  const { error } = await admin
    .from("platform_config")
    .upsert({ chave, valor, eh_segredo: false, semeado_do_env: false, updated_by: ator }, { onConflict: "chave" });
  if (error) logger.error("consulta_de_assinaturas.gravacao_falhou", { chave, codigo: error.code ?? null });
  return !error;
}

export const gravarHash = (admin: SupabaseClient, hash: string, ator: string) => gravarLinha(admin, LINHA_DO_HASH, hash, ator);
export const desligar = (admin: SupabaseClient, ator: string) => gravarLinha(admin, LINHA_DO_HASH, MARCA_DESLIGADA, ator);
export const gravarProvedor = (admin: SupabaseClient, provedor: string, ator: string) =>
  gravarLinha(admin, LINHA_DO_PROVEDOR, provedor, ator);

/**
 * "Última consulta recebida": no máximo uma escrita por minuto, para a rota não
 * gravar a cada chamada. Melhor esforço — a falha vira log, nunca derruba a resposta.
 */
export async function registrarConsulta(
  admin: SupabaseClient,
  anterior: SituacaoDaConsulta | null,
  quantidade: number,
  agora: Date = new Date(),
): Promise<void> {
  if (anterior !== null && agora.getTime() - Date.parse(anterior.em) < INTERVALO_DA_SITUACAO_MS) return;
  await gravarLinha(admin, LINHA_DA_ULTIMA, JSON.stringify({ em: agora.toISOString(), quantidade }), null);
}

// ─── o cursor ───────────────────────────────────────────────────────────────

export interface PosicaoDoCursor {
  readonly em: string;
  readonly id: string;
}

function chaveDoCursor(): Buffer {
  const segredo = env.INTERNAL_SECRET?.trim() ?? "";
  if (segredo.length < 16) throw new Error("INTERNAL_SECRET ausente ou curto demais: o cursor da consulta não teria como ser verificado");
  return createHmac("sha256", segredo).update(CONTEXTO_DO_CURSOR).digest();
}

function assinar(carga: string): Buffer {
  return createHmac("sha256", chaveDoCursor()).update(carga, "utf8").digest();
}

export function emitirCursor(posicao: PosicaoDoCursor): string {
  const carga = `${posicao.em}|${posicao.id}`;
  return `${Buffer.from(carga, "utf8").toString("base64url")}.${assinar(carga).toString("hex")}`;
}

/** `null` para tudo o que não for um cursor nosso e íntegro. Só lança se faltar o segredo do servidor. */
export function lerCursor(cursor: string): PosicaoDoCursor | null {
  if (!FORMATO_DO_CURSOR.test(cursor)) return null;
  const [codificada = "", assinaturaHex = ""] = cursor.split(".");
  const carga = Buffer.from(codificada, "base64url").toString("utf8");
  const esperada = assinar(carga);
  const recebida = Buffer.from(assinaturaHex, "hex");
  if (recebida.length !== esperada.length || !timingSafeEqual(recebida, esperada)) return null;
  const [em = "", id = "", ...resto] = carga.split("|");
  if (resto.length > 0 || Number.isNaN(Date.parse(em)) || !UUID.test(id)) return null;
  return { em, id };
}

// ─── o retrato ──────────────────────────────────────────────────────────────

/** Uma linha de `fn_parceiro_assinaturas_desde` (migration 9502). */
export interface LinhaDoRetrato {
  organization_id: string;
  apagada: boolean;
  nome: string | null;
  lido_em: string;
  atualizado_em: string | null;
  sujeito: string | null;
  isenta: boolean | null;
  plano_id: string | null;
  estado: string | null;
  trial_ate: string | null;
  ja_pagou: boolean | null;
  suspensa: boolean | null;
  tipo_de_suspensao: string | null;
}

export type RetratoDaEmpresa =
  | { id: string; apagada: true; lido_em: string }
  | {
      id: string;
      nome: string;
      apagada: false;
      lido_em: string;
      atualizado_em: string;
      dono: { provedor: string; sujeito: string } | null;
      assinatura:
        | { isenta: true }
        | { isenta: false; plano_id: string; estado: string; trial_ate: string | null; ja_pagou: boolean };
      operacao: { suspensa: boolean; tipo_de_suspensao: string | null };
    };

export interface PlanoDoRetrato {
  id: string;
  nome: string;
  max_assentos: number | null;
  max_canais: number | null;
  arquivado: boolean;
}

const iso = (v: string | null): string | null => (v === null ? null : new Date(v).toISOString());

/** Monta o retrato da §5.3 a partir da linha do banco. Só os campos do contrato, e nenhum outro. */
export function retratoDaLinha(l: LinhaDoRetrato, provedor: string | null): RetratoDaEmpresa {
  const lidoEm = iso(l.lido_em)!;
  if (l.apagada) return { id: l.organization_id, apagada: true, lido_em: lidoEm };
  return {
    id: l.organization_id,
    nome: l.nome ?? "",
    apagada: false,
    lido_em: lidoEm,
    atualizado_em: iso(l.atualizado_em) ?? lidoEm,
    dono: l.sujeito !== null && provedor !== null ? { provedor, sujeito: l.sujeito } : null,
    assinatura:
      l.isenta !== false || l.plano_id === null || l.estado === null
        ? { isenta: true }
        : { isenta: false, plano_id: l.plano_id, estado: l.estado, trial_ate: iso(l.trial_ate), ja_pagou: l.ja_pagou === true },
    operacao: { suspensa: l.suspensa === true, tipo_de_suspensao: l.suspensa === true ? l.tipo_de_suspensao : null },
  };
}

export async function lerPlanos(admin: SupabaseClient): Promise<PlanoDoRetrato[]> {
  const { data, error } = await admin
    .from("cobranca_planos")
    .select("id, nome, max_assentos, max_canais, arquivado_em")
    .order("nome");
  if (error) throw new Error(`consulta_de_assinaturas: planos ilegíveis (${error.code ?? "sem_codigo"})`);
  return ((data ?? []) as Array<{ id: string; nome: string; max_assentos: number | null; max_canais: number | null; arquivado_em: string | null }>).map(
    (p) => ({ id: p.id, nome: p.nome, max_assentos: p.max_assentos, max_canais: p.max_canais, arquivado: p.arquivado_em !== null }),
  );
}
