/**
 * PROVEDORES DE ENTRADA PRÓPRIOS — a leitura (F3 §5.2).
 *
 * O administrador da instalação cadastra no GoTrue um provedor OIDC
 * (`custom:<slug>`, em `/admin/entrar-com-outro-sistema`) e a tela de entrar
 * mostra "Entrar com <nome>". Esta é a única porta de LEITURA dessa lista.
 *
 * ─── ⚠️ Exceção declarada à regra de `lib/supabase/admin.ts` ─────────────────
 *
 * `lib/supabase/admin.ts` proíbe a chave de serviço em "rota acionada por
 * usuário final em fluxo normal". Esta leitura serve a TELA PÚBLICA de entrar
 * (`/login`, `/signup`) e a rota de um clique (`/auth/entrar/[slug]`), e mesmo
 * assim usa `createAdminClient()` — porque o GoTrue só lista provedores próprios
 * pela API de admin (`GET /admin/custom-providers`); o `/settings` público não os
 * mostra (medido no GoTrue v2.196.0). O que torna a exceção aceitável:
 *
 *  - é LEITURA, sem dado de organização nem de pessoa — a lista é da instalação;
 *  - o que sai para a tela é só `{ slug, nome }` dos LIGADOS (`provedoresProprios`).
 *    O emissor fica no servidor (`provedorProprio`), para a conferência do §5.4;
 *    `client_id` e segredo nunca saem daqui (o segredo nem volta do GoTrue);
 *  - memória de 60 s: quem martela o `/login` não martela o GoTrue.
 *
 * ─── Nunca lança ─────────────────────────────────────────────────────────────
 *
 * Falha ou prazo (3 s) vencido devolve `[]` e vai para o log: a tela de entrar
 * continua com senha e Google, só sem os botões próprios. A falha fica FORA da
 * memória — uma queda de rede não vira "não há provedores" por 60 s.
 */
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

/** O prefixo que o GoTrue exige no identificador (`custom:<slug>`). */
export const PREFIXO_DO_PROVEDOR = "custom:";
/** 2 a 40 entre letras minúsculas, números e hífen (F3 §5.3). */
export const FORMATO_DO_SLUG = /^[a-z0-9-]{2,40}$/;

/** O que a TELA pode saber de um provedor. */
export interface ProvedorProprio {
  slug: string;
  nome: string;
}

/** O que só o SERVIDOR sabe. */
export interface ProvedorProprioDoServidor extends ProvedorProprio {
  emissor: string;
  /** Onde ler a descoberta: a que o GoTrue usa (`discovery_url` ou o padrão do emissor). */
  descoberta: string;
}

const TTL_MS = 60_000;
const PRAZO_MS = 3_000;

type Memo = { readonly provedores: ProvedorProprioDoServidor[]; readonly expiraEm: number };
type EstadoGlobal = typeof globalThis & {
  __provedoresProprios?: Memo;
  __geracaoProvedoresProprios?: number;
  __emissoresConferidos?: Map<string, number>;
};

/** `custom:spy` → `spy`; qualquer outra forma → `null`. */
export function slugDoIdentificador(identificador: string): string | null {
  if (!identificador.startsWith(PREFIXO_DO_PROVEDOR)) return null;
  const slug = identificador.slice(PREFIXO_DO_PROVEDOR.length);
  return FORMATO_DO_SLUG.test(slug) ? slug : null;
}

/** A URL da descoberta que o GoTrue usa: `discovery_url` ou `<emissor>/.well-known/openid-configuration`. */
export function urlDaDescoberta(emissor: string, discoveryUrl?: string | null): string {
  if (discoveryUrl) return discoveryUrl;
  return `${emissor.replace(/\/+$/, "")}/.well-known/openid-configuration`;
}

function comPrazo<T>(promessa: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolver, rejeitar) => {
    const timer = setTimeout(() => rejeitar(new Error(`prazo de ${ms} ms vencido`)), ms);
    promessa.then(
      (v) => {
        clearTimeout(timer);
        resolver(v);
      },
      (e) => {
        clearTimeout(timer);
        rejeitar(e);
      },
    );
  });
}

async function lerDoGoTrue(): Promise<ProvedorProprioDoServidor[]> {
  const { data, error } = await comPrazo(
    createAdminClient().auth.admin.customProviders.listProviders({ type: "oidc" }),
    PRAZO_MS,
  );
  if (error) throw error;
  const provedores: ProvedorProprioDoServidor[] = [];
  for (const p of data.providers) {
    if (p.enabled === false || p.provider_type !== "oidc" || !p.issuer) continue;
    const slug = slugDoIdentificador(p.identifier);
    if (!slug) continue;
    const nome = (p.name ?? "").trim() || slug;
    provedores.push({ slug, nome, emissor: p.issuer, descoberta: urlDaDescoberta(p.issuer, p.discovery_url) });
  }
  return provedores.sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
}

async function lerComMemoria(): Promise<ProvedorProprioDoServidor[]> {
  const global = globalThis as EstadoGlobal;
  const atual = global.__provedoresProprios;
  if (atual && atual.expiraEm > Date.now()) return atual.provedores;
  const geracao = global.__geracaoProvedoresProprios ?? 0;
  try {
    const provedores = await lerDoGoTrue();
    // A geração impede que uma leitura em voo, iniciada ANTES de uma escrita,
    // ressuscite a lista antiga por 60 s.
    if ((global.__geracaoProvedoresProprios ?? 0) === geracao) {
      global.__provedoresProprios = { provedores, expiraEm: Date.now() + TTL_MS };
    }
    return provedores;
  } catch (erro) {
    logger.warn("provedores_proprios.leitura_falhou", {
      erro: erro instanceof Error ? erro.message.slice(0, 200) : String(erro).slice(0, 200),
    });
    return [];
  }
}

/** Para a TELA: só `{ slug, nome }` dos provedores ligados. Nunca lança. */
export async function provedoresProprios(): Promise<ProvedorProprio[]> {
  return (await lerComMemoria()).map(({ slug, nome }) => ({ slug, nome }));
}

/** Para o SERVIDOR: o provedor do `slug`, com emissor — ou `null` (fora da lista). */
export async function provedorProprio(slug: string | null | undefined): Promise<ProvedorProprioDoServidor | null> {
  if (!slug || !FORMATO_DO_SLUG.test(slug)) return null;
  return (await lerComMemoria()).find((p) => p.slug === slug) ?? null;
}

/** Uma linha da lista de `/admin/entrar-com-outro-sistema`. Sem `client_id` nem segredo. */
export interface ProvedorDoAdmin {
  identificador: string;
  nome: string;
  emissor: string;
}

/**
 * A lista que a tela de ADMIN mostra: fresca (sem memória — quem acabou de criar
 * quer ver), com o emissor (o admin é quem o cadastrou). `null` = não deu para
 * ler, e a tela diz isso em vez de mostrar "nenhum".
 */
export async function provedoresDoAdmin(): Promise<ProvedorDoAdmin[] | null> {
  try {
    return (await lerDoGoTrue()).map((p) => ({
      identificador: `${PREFIXO_DO_PROVEDOR}${p.slug}`,
      nome: p.nome,
      emissor: p.emissor,
    }));
  } catch (erro) {
    logger.warn("provedores_proprios.leitura_do_admin_falhou", {
      erro: erro instanceof Error ? erro.message.slice(0, 200) : String(erro).slice(0, 200),
    });
    return null;
  }
}

/** As actions de `/admin` chamam depois de criar ou remover. */
export function invalidarProvedoresProprios(): void {
  const global = globalThis as EstadoGlobal;
  global.__geracaoProvedoresProprios = (global.__geracaoProvedoresProprios ?? 0) + 1;
  delete global.__provedoresProprios;
  global.__emissoresConferidos?.clear();
}

// ─── A conferência do emissor (F3 §5.4, passo 2) ─────────────────────────────
//
// O GoTrue guarda a descoberta em cache por 1 h: com o provedor parado, ele
// mandaria a pessoa a uma página fora do ar, fora do CRM e sem volta. Antes de
// sair para lá, um GET na descoberta (2 s). O "ok" fica 30 s em memória; a falha
// não fica — a próxima tentativa confere de novo.

const PRAZO_DO_EMISSOR_MS = 2_000;
const TTL_DO_EMISSOR_MS = 30_000;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

function emLoopback(bruto: string): boolean {
  try {
    return LOOPBACK.has(new URL(bruto).hostname);
  } catch {
    return false;
  }
}

/**
 * `PROVEDORES_PROPRIOS_EMISSOR_TESTE=simulado` responde "de pé" sem ir à rede —
 * SÓ com o app em loopback (o e2e, critério 208). Numa VPS, `NEXT_PUBLIC_APP_URL`
 * nunca é loopback e a variável é ignorada. Molde de `COBRANCA_API_BASE_URL_TESTE`.
 */
export function emissorSimuladoParaTeste(): boolean {
  return (env.PROVEDORES_PROPRIOS_EMISSOR_TESTE ?? "").trim() === "simulado" && emLoopback(env.NEXT_PUBLIC_APP_URL ?? "");
}

/** O emissor responde agora? `true` = pode mandar a pessoa para lá. Nunca lança. */
export async function emissorDePe(provedor: ProvedorProprioDoServidor): Promise<boolean> {
  if (emissorSimuladoParaTeste()) return true;
  const global = globalThis as EstadoGlobal;
  const conferidos = (global.__emissoresConferidos ??= new Map());
  const ate = conferidos.get(provedor.slug);
  if (ate && ate > Date.now()) return true;
  try {
    const resposta = await fetch(provedor.descoberta, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(PRAZO_DO_EMISSOR_MS),
    });
    if (!resposta.ok) throw new Error(`HTTP ${resposta.status}`);
    const corpo = (await resposta.json()) as { issuer?: unknown } | null;
    // O GoTrue exige o emissor EXATO; se ele mudou, o login falharia lá.
    if (corpo?.issuer !== provedor.emissor) throw new Error("emissor diferente na descoberta");
    conferidos.set(provedor.slug, Date.now() + TTL_DO_EMISSOR_MS);
    return true;
  } catch (erro) {
    logger.warn("provedores_proprios.emissor_fora_do_ar", {
      provedor: provedor.slug,
      erro: erro instanceof Error ? erro.message.slice(0, 200) : String(erro).slice(0, 200),
    });
    return false;
  }
}
