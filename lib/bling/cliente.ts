/**
 * Cliente da API do Bling (MP1, D2 e D8): OAuth, renovação por aluguel, tetos
 * do `/oauth/token`, ritmo de 2 por segundo, teto diário e 429.
 *
 * Toda chamada leva `enable-jwt: 1`. Nenhum token, credencial ou corpo de
 * resposta vai para log ou para `bling_execucoes`: só o código do erro.
 * A integração nunca escreve no Bling — só GET, e POST no `/oauth/*`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { decryptWebhookSecret, encryptWebhookSecret } from "@/lib/webhooks/secrets";

import {
  ALUGUEL_DA_RENOVACAO_S,
  enderecosDoBling,
  type EnderecosDoBling,
  INTERVALO_MINIMO_MS,
  JANELA_DO_ESTOURO_MS,
  RENOVAR_ANTES_MS,
  TEMPO_LIMITE_MS,
  TEMPO_LIMITE_TOKEN_MS,
  TESTE_DEPOIS_DO_429_DIARIO_MS,
  TETO_TOKEN_DA_INSTALACAO_POR_MINUTO,
} from "./constantes";
import { tokenSchema } from "./tipos";

export type CodigoDoErro =
  | "sem_conexao"
  | "precisa_reconectar"
  | "desconectada"
  | "renovacao_ocupada"
  | "teto_do_token"
  | "limite_diario"
  | "teto_diario"
  | "orcamento"
  | "transitorio"
  | "resposta_invalida"
  | "recusado";

export class ErroDoBling extends Error {
  constructor(
    readonly codigo: CodigoDoErro,
    readonly status: number | null = null,
  ) {
    super(`bling:${codigo}${status ? `:${status}` : ""}`);
    this.name = "ErroDoBling";
  }
  get transitorio(): boolean {
    return this.codigo === "transitorio" || this.codigo === "renovacao_ocupada" || this.codigo === "teto_do_token";
  }
}

export interface DepsDoBling {
  db: SupabaseClient;
  fetch?: typeof fetch;
  agora?: () => Date;
  dormir?: (ms: number) => Promise<void>;
  enderecos?: EnderecosDoBling;
  aleatorio?: () => number;
}

export interface ConexaoDoBling {
  id: string;
  organization_id: string;
  estado: string;
  client_id_cifrado: string | null;
  client_secret_cifrado: string | null;
  access_token_cifrado: string | null;
  refresh_token_cifrado: string | null;
  access_expira_em: string | null;
  renovando_ate: string | null;
  renovacao_estourou_em: string | null;
  ultima_renovacao_em: string | null;
  bling_empresa_id: string | null;
}

const COLUNAS_DA_CONEXAO =
  "id, organization_id, estado, client_id_cifrado, client_secret_cifrado, access_token_cifrado, refresh_token_cifrado, access_expira_em, renovando_ate, renovacao_estourou_em, ultima_renovacao_em, bling_empresa_id";

export async function lerConexao(db: SupabaseClient, orgId: string): Promise<ConexaoDoBling | null> {
  const { data, error } = await db.from("bling_conexoes").select(COLUNAS_DA_CONEXAO).eq("organization_id", orgId).maybeSingle();
  if (error) throw new ErroDoBling("transitorio");
  return (data as ConexaoDoBling | null) ?? null;
}

const dormirDeVerdade = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function cifrar(db: SupabaseClient, texto: string): Promise<string> {
  const c = await encryptWebhookSecret(db, texto);
  if (!c) throw new ErroDoBling("transitorio");
  return c;
}

export async function decifrar(db: SupabaseClient, cifrado: string | null): Promise<string | null> {
  if (!cifrado) return null;
  return decryptWebhookSecret(db, cifrado);
}

/** O erro OAuth do corpo, nas duas formas que o Bling usa (`{error:"x"}` e `{error:{type:"x"}}`). */
export function erroOauth(corpo: unknown): string | null {
  if (!corpo || typeof corpo !== "object") return null;
  const e = (corpo as { error?: unknown }).error;
  if (typeof e === "string") return e;
  if (e && typeof e === "object") {
    const t = (e as { type?: unknown; code?: unknown }).type ?? (e as { code?: unknown }).code;
    if (typeof t === "string") return t;
  }
  return null;
}

/** `period` do 429 do Bling (D8): `second` ou `day`. */
export function periodoDo429(corpo: unknown): "second" | "day" | null {
  const procurar = (o: unknown, profundidade: number): unknown => {
    if (!o || typeof o !== "object" || profundidade > 3) return null;
    for (const [k, v] of Object.entries(o)) {
      if (k === "period" && typeof v === "string") return v;
      const achado = procurar(v, profundidade + 1);
      if (achado) return achado;
    }
    return null;
  };
  const p = procurar(corpo, 0);
  if (typeof p !== "string") return null;
  const n = p.toLowerCase();
  return n.startsWith("sec") ? "second" : n.startsWith("day") || n.startsWith("dia") ? "day" : null;
}

function basic(clientId: string, segredo: string): string {
  return `Basic ${Buffer.from(`${clientId}:${segredo}`).toString("base64")}`;
}

export async function comTempoLimite(f: typeof fetch, url: string, init: RequestInit, ms: number): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await f(url, { ...init, signal: ctrl.signal, redirect: "error", cache: "no-store" });
  } finally {
    clearTimeout(t);
  }
}

export async function corpoJson(r: Response): Promise<unknown> {
  try {
    return await r.json();
  } catch {
    return null;
  }
}

export interface ResultadoDoToken {
  acesso: string;
  renovacao: string | null;
  expiraEm: Date;
}

/**
 * POST no `/oauth/token` (troca do `code` ou renovação). Sem log do corpo.
 * `estourou` = o tempo limite (10 s) venceu sem resposta.
 */
export async function chamarToken(
  deps: Pick<DepsDoBling, "fetch" | "agora" | "enderecos">,
  credenciais: { clientId: string; segredo: string },
  corpo: Record<string, string>,
): Promise<{ ok: true; token: ResultadoDoToken } | { ok: false; erro: string | null; status: number | null; estourou: boolean }> {
  const f = deps.fetch ?? fetch;
  const end = deps.enderecos ?? enderecosDoBling();
  const agora = deps.agora ?? (() => new Date());
  let r: Response;
  try {
    r = await comTempoLimite(
      f,
      end.token,
      {
        method: "POST",
        headers: {
          Authorization: basic(credenciais.clientId, credenciais.segredo),
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "1.0",
          "enable-jwt": "1",
        },
        body: new URLSearchParams(corpo).toString(),
      },
      TEMPO_LIMITE_TOKEN_MS,
    );
  } catch (e) {
    const estourou = (e as { name?: string }).name === "AbortError";
    return { ok: false, erro: null, status: null, estourou };
  }
  const json = await corpoJson(r);
  if (!r.ok) return { ok: false, erro: erroOauth(json), status: r.status, estourou: false };
  const t = tokenSchema.safeParse(json);
  if (!t.success) return { ok: false, erro: "resposta_invalida", status: r.status, estourou: false };
  return {
    ok: true,
    token: {
      acesso: t.data.access_token,
      renovacao: t.data.refresh_token ?? null,
      expiraEm: new Date(agora().getTime() + t.data.expires_in * 1000),
    },
  };
}

/**
 * Revoga UM token (D2). Nunca manda `revoke_action`: ele derrubaria a conexão
 * de outra organização com a mesma conta. Devolve se o Bling aceitou.
 */
export async function revogarToken(
  deps: Pick<DepsDoBling, "fetch" | "enderecos">,
  credenciais: { clientId: string; segredo: string },
  token: string,
  tipo: "access_token" | "refresh_token",
): Promise<boolean> {
  const f = deps.fetch ?? fetch;
  const end = deps.enderecos ?? enderecosDoBling();
  try {
    const r = await comTempoLimite(
      f,
      end.revogacao,
      {
        method: "POST",
        headers: {
          Authorization: basic(credenciais.clientId, credenciais.segredo),
          "Content-Type": "application/x-www-form-urlencoded",
          "enable-jwt": "1",
        },
        body: new URLSearchParams({ token, token_type_hint: tipo }).toString(),
      },
      TEMPO_LIMITE_TOKEN_MS,
    );
    return r.ok;
  } catch {
    return false;
  }
}

/** Grava os tokens (sempre regrava o de renovação que vier na resposta). */
export async function gravarTokens(db: SupabaseClient, conexaoId: string, token: ResultadoDoToken, extra: Record<string, unknown> = {}): Promise<void> {
  const patch: Record<string, unknown> = {
    access_token_cifrado: await cifrar(db, token.acesso),
    access_expira_em: token.expiraEm.toISOString(),
    updated_at: new Date().toISOString(),
    ...extra,
  };
  if (token.renovacao) patch.refresh_token_cifrado = await cifrar(db, token.renovacao);
  const { error } = await db.from("bling_conexoes").update(patch).eq("id", conexaoId);
  if (error) throw new ErroDoBling("transitorio");
}

export async function credenciaisDa(db: SupabaseClient, c: ConexaoDoBling): Promise<{ clientId: string; segredo: string } | null> {
  const clientId = await decifrar(db, c.client_id_cifrado);
  const segredo = await decifrar(db, c.client_secret_cifrado);
  return clientId && segredo ? { clientId, segredo } : null;
}

/** Resultado de uma tentativa de renovação, para o chamador e os testes. */
export type DesfechoDaRenovacao = "renovado" | "outro_renovou" | "ocupada" | "teto" | "transitorio" | "precisa_reconectar" | "desconectada";

/**
 * Renovação por aluguel (D2):
 * 1. `UPDATE … SET renovando_ate = now()+30s WHERE id AND (renovando_ate IS NULL OR < now()) RETURNING`;
 * 2. quem não pega o aluguel espera e relê;
 * 3. depois do aluguel, relê e só renova se ainda estiver vencendo;
 * 4. tetos: 1 por minuto na conexão e 10 por minuto na instalação.
 */
export async function renovar(deps: DepsDoBling, orgId: string): Promise<DesfechoDaRenovacao> {
  const { db } = deps;
  const agora = deps.agora ?? (() => new Date());
  const dormir = deps.dormir ?? dormirDeVerdade;
  const agoraIso = agora().toISOString();
  const ate = new Date(agora().getTime() + ALUGUEL_DA_RENOVACAO_S * 1000).toISOString();
  const { data: pegou, error } = await db
    .from("bling_conexoes")
    .update({ renovando_ate: ate })
    .eq("organization_id", orgId)
    .eq("estado", "conectada")
    .or(`renovando_ate.is.null,renovando_ate.lt.${agoraIso}`)
    .select(COLUNAS_DA_CONEXAO);
  if (error) return "transitorio";
  const linha = (pegou as ConexaoDoBling[] | null)?.[0];
  if (!linha) {
    // Outra execução tem o aluguel: espera e relê.
    for (let i = 0; i < 12; i++) {
      await dormir(1000);
      const c = await lerConexao(db, orgId);
      if (!c || c.estado !== "conectada") return c?.estado === "precisa_reconectar" ? "precisa_reconectar" : "desconectada";
      if (!precisaRenovar(c, agora())) return "outro_renovou";
      if (!c.renovando_ate || Date.parse(c.renovando_ate) < agora().getTime()) break;
    }
    return "ocupada";
  }
  const soltar = async (extra: Record<string, unknown> = {}) => {
    await db.from("bling_conexoes").update({ renovando_ate: null, ...extra }).eq("id", linha.id);
  };
  if (!precisaRenovar(linha, agora())) {
    await soltar();
    return "outro_renovou";
  }
  if (linha.ultima_renovacao_em && agora().getTime() - Date.parse(linha.ultima_renovacao_em) < 60_000) {
    await soltar();
    return "teto";
  }
  const { data: coube } = await db.rpc("fn_bling_reservar_token", { p_teto: TETO_TOKEN_DA_INSTALACAO_POR_MINUTO });
  if (coube !== true) {
    await soltar();
    return "teto";
  }
  const cred = await credenciaisDa(db, linha);
  const refresh = await decifrar(db, linha.refresh_token_cifrado);
  if (!cred || !refresh) {
    await soltar({ estado: "precisa_reconectar", motivo: "sem_token" });
    return "precisa_reconectar";
  }
  const r = await chamarToken(deps, cred, { grant_type: "refresh_token", refresh_token: refresh });
  if (r.ok) {
    await gravarTokens(db, linha.id, r.token, {
      renovando_ate: null,
      ultima_renovacao_em: agora().toISOString(),
      renovacao_estourou_em: null,
    });
    return "renovado";
  }
  if (r.estourou) {
    await soltar({ renovacao_estourou_em: agora().toISOString(), ultima_renovacao_em: agora().toISOString() });
    return "transitorio";
  }
  if (r.erro === "invalid_client") {
    await soltar({ estado: "desconectada", desconectado_em: agora().toISOString(), motivo: "invalid_client" });
    return "desconectada";
  }
  if (r.erro === "invalid_grant") {
    // O Bling pode ter renovado sem a resposta chegar.
    if (linha.renovacao_estourou_em && agora().getTime() - Date.parse(linha.renovacao_estourou_em) <= JANELA_DO_ESTOURO_MS) {
      await soltar({ estado: "precisa_reconectar", motivo: "invalid_grant_depois_do_estouro" });
      return "precisa_reconectar";
    }
    const relida = await lerConexao(db, orgId);
    if (relida && relida.refresh_token_cifrado !== linha.refresh_token_cifrado && !precisaRenovar(relida, agora())) {
      await soltar();
      return "outro_renovou";
    }
    await soltar({ estado: "desconectada", desconectado_em: agora().toISOString(), motivo: "invalid_grant" });
    return "desconectada";
  }
  // 429, 5xx, rede: transitório.
  await soltar({ ultima_renovacao_em: agora().toISOString() });
  return "transitorio";
}

export function precisaRenovar(c: Pick<ConexaoDoBling, "access_expira_em" | "access_token_cifrado">, agora: Date): boolean {
  if (!c.access_token_cifrado || !c.access_expira_em) return true;
  return Date.parse(c.access_expira_em) - agora.getTime() < RENOVAR_ANTES_MS;
}

// ── Chamadas da API ────────────────────────────────────────────────────────

export interface UsoDaExecucao {
  chamadas: number;
}

export interface OpcoesDoCliente {
  /** Prazo da execução (orçamento do cron). */
  prazo: Date;
  /** Chamadas já feitas hoje e o teto do dia (D8). */
  usoDoDia: number;
  tetoDiario: number;
  /** 429 diário em vigor: só 1 chamada de teste por hora. */
  bloqueadoDesde: string | null;
  proximoTesteEm: string | null;
}

export class ClienteDoBling {
  readonly uso: UsoDaExecucao = { chamadas: 0 };
  /** 429 diário visto nesta execução. */
  limiteDiario = false;
  /** O 429 diário saiu nesta execução (a chamada de teste passou). */
  liberouLimiteDiario = false;
  private ultima = 0;
  private token: string | null = null;
  private readonly f: typeof fetch;
  private readonly agora: () => Date;
  private readonly dormir: (ms: number) => Promise<void>;
  private readonly end: EnderecosDoBling;
  private readonly aleatorio: () => number;

  constructor(
    private readonly deps: DepsDoBling,
    readonly orgId: string,
    private readonly opcoes: OpcoesDoCliente,
  ) {
    this.f = deps.fetch ?? fetch;
    this.agora = deps.agora ?? (() => new Date());
    this.dormir = deps.dormir ?? dormirDeVerdade;
    this.end = deps.enderecos ?? enderecosDoBling();
    this.aleatorio = deps.aleatorio ?? Math.random;
  }

  /** A execução ainda está dentro do orçamento (sem contar o Bling)? */
  noPrazo(): boolean {
    return this.agora().getTime() < this.opcoes.prazo.getTime();
  }

  /** Ainda dá para chamar o Bling nesta execução? */
  podeChamar(): boolean {
    if (this.agora().getTime() >= this.opcoes.prazo.getTime()) return false;
    if (this.opcoes.usoDoDia + this.uso.chamadas >= this.opcoes.tetoDiario) return false;
    if (this.opcoes.bloqueadoDesde && !this.liberouLimiteDiario) {
      if (this.uso.chamadas > 0) return false;
      if (this.opcoes.proximoTesteEm && Date.parse(this.opcoes.proximoTesteEm) > this.agora().getTime()) return false;
    }
    return !this.limiteDiario;
  }

  private async tokenDeAcesso(): Promise<string> {
    if (this.token) return this.token;
    let c = await lerConexao(this.deps.db, this.orgId);
    if (!c || c.estado !== "conectada") throw new ErroDoBling(c?.estado === "precisa_reconectar" ? "precisa_reconectar" : "sem_conexao");
    if (precisaRenovar(c, this.agora())) {
      const d = await renovar(this.deps, this.orgId);
      if (d === "precisa_reconectar") throw new ErroDoBling("precisa_reconectar");
      if (d === "desconectada") throw new ErroDoBling("desconectada");
      c = await lerConexao(this.deps.db, this.orgId);
      if (!c || !c.access_token_cifrado || !c.access_expira_em) throw new ErroDoBling("transitorio");
      if (Date.parse(c.access_expira_em) <= this.agora().getTime()) {
        throw new ErroDoBling(d === "teto" ? "teto_do_token" : d === "ocupada" ? "renovacao_ocupada" : "transitorio");
      }
    }
    const t = await decifrar(this.deps.db, c.access_token_cifrado);
    if (!t) throw new ErroDoBling("precisa_reconectar");
    this.token = t;
    return t;
  }

  /**
   * GET na API. Devolve `null` em 404. Ritmo de 2/s; 429 por segundo espera com
   * recuo e variação; 429 por dia para tudo (D8).
   */
  async get(caminho: string, query: Record<string, string | number | string[] | undefined> = {}): Promise<unknown | null> {
    const url = new URL(`${this.end.api}${caminho}`);
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) for (const x of v) url.searchParams.append(k, x);
      else url.searchParams.set(k, String(v));
    }
    for (let tentativa = 0; tentativa < 4; tentativa++) {
      if (!this.podeChamar()) {
        if (this.limiteDiario || this.opcoes.bloqueadoDesde) throw new ErroDoBling("limite_diario");
        if (this.opcoes.usoDoDia + this.uso.chamadas >= this.opcoes.tetoDiario) throw new ErroDoBling("teto_diario");
        throw new ErroDoBling("orcamento");
      }
      const espera = this.ultima + INTERVALO_MINIMO_MS - this.agora().getTime();
      if (espera > 0) await this.dormir(espera);
      const token = await this.tokenDeAcesso();
      this.ultima = this.agora().getTime();
      this.uso.chamadas += 1;
      let r: Response;
      try {
        r = await comTempoLimite(
          this.f,
          url.toString(),
          { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "enable-jwt": "1" } },
          TEMPO_LIMITE_MS,
        );
      } catch {
        throw new ErroDoBling("transitorio");
      }
      if (r.status === 404) {
        this.marcarLiberado();
        return null;
      }
      if (r.status === 401) {
        // Token recusado: renova uma vez e tenta de novo.
        this.token = null;
        await this.deps.db.from("bling_conexoes").update({ access_expira_em: this.agora().toISOString() }).eq("organization_id", this.orgId);
        if (tentativa === 0) continue;
        throw new ErroDoBling("recusado", 401);
      }
      if (r.status === 429) {
        const periodo = periodoDo429(await corpoJson(r));
        if (periodo === "day") {
          this.limiteDiario = true;
          throw new ErroDoBling("limite_diario", 429);
        }
        await this.dormir(1000 * 2 ** tentativa + Math.floor(this.aleatorio() * 500));
        continue;
      }
      if (r.status >= 500) throw new ErroDoBling("transitorio", r.status);
      if (!r.ok) throw new ErroDoBling("recusado", r.status);
      this.marcarLiberado();
      return corpoJson(r);
    }
    throw new ErroDoBling("transitorio", 429);
  }

  private marcarLiberado(): void {
    if (this.opcoes.bloqueadoDesde) this.liberouLimiteDiario = true;
  }

  /** O próximo teste depois de um 429 diário (1 por hora). */
  proximoTeste(): string {
    return new Date(this.agora().getTime() + TESTE_DEPOIS_DO_429_DIARIO_MS).toISOString();
  }
}
