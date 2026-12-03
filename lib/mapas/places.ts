/**
 * Places API (New) do Google — o enriquecimento das empresas (MP1, D11.2).
 *
 * Duas chamadas, cada uma cobrada por um SKU próprio, e só com os campos pedidos
 * pela especificação (o `X-Goog-FieldMask` é o que decide o SKU):
 *
 *   - **Text Search (New), SKU Pro:** `places.id`, `places.displayName`,
 *     `places.addressComponents`, `places.googleMapsUri`; `pageSize` 5,
 *     `regionCode` br, `languageCode` pt-BR;
 *   - **Place Details (New), SKU Enterprise:** `websiteUri`, `nationalPhoneNumber`.
 *
 * A chave vai no cabeçalho `X-Goog-Api-Key`, nunca na URL; nada daqui registra a
 * chave. Host fixo: nada vem de input, então não há destino a validar contra SSRF.
 * O `place_id` vai na URL do Details depois de conferido contra um padrão estrito.
 *
 * A falha diz POR QUE o Google recusou, porque cada motivo pede uma ação
 * diferente de quem configura: a Places API (New) não habilitada na chave
 * (`api_desativada`), a chave inválida ou restrita (`chave_recusada`), cota ou
 * faturamento (`cota`), rede (`rede`).
 */
import { z } from "zod";

export const URL_DO_TEXT_SEARCH = "https://places.googleapis.com/v1/places:searchText";
export const URL_DO_DETAILS = "https://places.googleapis.com/v1/places/";
export const CAMPOS_DO_TEXT_SEARCH = "places.id,places.displayName,places.addressComponents,places.googleMapsUri";
export const CAMPOS_DO_DETAILS = "websiteUri,nationalPhoneNumber";
export const TEMPO_LIMITE_DO_PLACES_MS = 8_000;

export type MotivoDaRecusaDoPlaces = "api_desativada" | "chave_recusada" | "cota" | "rede" | "desconhecido";

export type ResultadoDoPlaces<T> = { ok: true; dados: T } | { ok: false; motivo: MotivoDaRecusaDoPlaces; detalhe?: string };

const componenteSchema = z
  .object({
    longText: z.string().optional(),
    shortText: z.string().optional(),
    types: z.array(z.string()).optional(),
  })
  .passthrough();

const lugarSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{8,300}$/),
    displayName: z.object({ text: z.string().optional() }).passthrough().optional(),
    addressComponents: z.array(componenteSchema).optional(),
    googleMapsUri: z.string().url().optional(),
  })
  .passthrough();

export type LugarDoMaps = z.infer<typeof lugarSchema>;

const buscaSchema = z.object({ places: z.array(z.unknown()).optional() }).passthrough();

const detalhesSchema = z
  .object({
    websiteUri: z.string().optional(),
    nationalPhoneNumber: z.string().optional(),
  })
  .passthrough();

export type DetalhesDoMaps = { website: string | null; telefone: string | null };

/**
 * O motivo de uma resposta de erro do Places (New). Formato do Google:
 * `{ error: { code, status, message, details: [{ reason }] } }`.
 */
export function motivoDoErroDoPlaces(status: number, corpo: unknown): { motivo: MotivoDaRecusaDoPlaces; detalhe?: string } {
  const erro = (corpo as { error?: { status?: unknown; message?: unknown; details?: unknown } } | null)?.error;
  const mensagem = typeof erro?.message === "string" ? erro.message.slice(0, 300) : undefined;
  const razoes = Array.isArray(erro?.details)
    ? (erro.details as Array<{ reason?: unknown }>).map((d) => (typeof d?.reason === "string" ? d.reason : "")).filter(Boolean)
    : [];
  const tem = (r: string) => razoes.includes(r);
  if (tem("SERVICE_DISABLED") || /has not been used|is disabled|not been enabled|not enabled/i.test(mensagem ?? "")) {
    return { motivo: "api_desativada", detalhe: mensagem };
  }
  if (tem("BILLING_DISABLED") || status === 429 || erro?.status === "RESOURCE_EXHAUSTED") return { motivo: "cota", detalhe: mensagem };
  if (
    tem("API_KEY_INVALID") ||
    tem("API_KEY_SERVICE_BLOCKED") ||
    tem("API_KEY_HTTP_REFERRER_BLOCKED") ||
    tem("API_KEY_IP_ADDRESS_BLOCKED") ||
    status === 401 ||
    status === 403 ||
    /api key/i.test(mensagem ?? "")
  ) {
    return { motivo: "chave_recusada", detalhe: mensagem };
  }
  if (status >= 500) return { motivo: "rede", detalhe: mensagem ?? `HTTP ${status}` };
  return { motivo: "desconhecido", detalhe: mensagem ?? `HTTP ${status}` };
}

async function chamar(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  tempoLimiteMs: number,
): Promise<ResultadoDoPlaces<unknown>> {
  let res: Response;
  try {
    res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(tempoLimiteMs) });
  } catch (err) {
    return { ok: false, motivo: "rede", detalhe: err instanceof Error ? err.name : "erro" };
  }
  let corpo: unknown = null;
  try {
    corpo = await res.json();
  } catch {
    if (res.ok) return { ok: false, motivo: "rede", detalhe: `HTTP ${res.status} sem JSON` };
  }
  if (!res.ok) return { ok: false, ...motivoDoErroDoPlaces(res.status, corpo) };
  return { ok: true, dados: corpo };
}

export interface OpcoesDoPlaces {
  fetchImpl?: typeof fetch;
  tempoLimiteMs?: number;
}

/** Text Search (New), SKU Pro. Devolve os lugares que passam na forma; o resto é ignorado. */
export async function buscarNoMaps(
  chave: string,
  consulta: string,
  opcoes: OpcoesDoPlaces = {},
): Promise<ResultadoDoPlaces<LugarDoMaps[]>> {
  const r = await chamar(
    URL_DO_TEXT_SEARCH,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": chave,
        "X-Goog-FieldMask": CAMPOS_DO_TEXT_SEARCH,
      },
      body: JSON.stringify({ textQuery: consulta, pageSize: 5, regionCode: "br", languageCode: "pt-BR" }),
    },
    opcoes.fetchImpl ?? fetch,
    opcoes.tempoLimiteMs ?? TEMPO_LIMITE_DO_PLACES_MS,
  );
  if (!r.ok) return r;
  const busca = buscaSchema.safeParse(r.dados);
  if (!busca.success) return { ok: false, motivo: "desconhecido", detalhe: "resposta do Text Search fora da forma" };
  const lugares: LugarDoMaps[] = [];
  for (const item of busca.data.places ?? []) {
    const l = lugarSchema.safeParse(item);
    if (l.success) lugares.push(l.data);
  }
  return { ok: true, dados: lugares };
}

/** Place Details (New), SKU Enterprise: site e telefone nacional. */
export async function detalharNoMaps(
  chave: string,
  placeId: string,
  opcoes: OpcoesDoPlaces = {},
): Promise<ResultadoDoPlaces<DetalhesDoMaps>> {
  if (!/^[A-Za-z0-9_-]{8,300}$/.test(placeId)) return { ok: false, motivo: "desconhecido", detalhe: "place_id fora da forma" };
  const r = await chamar(
    `${URL_DO_DETAILS}${placeId}`,
    {
      method: "GET",
      headers: { "X-Goog-Api-Key": chave, "X-Goog-FieldMask": CAMPOS_DO_DETAILS },
    },
    opcoes.fetchImpl ?? fetch,
    opcoes.tempoLimiteMs ?? TEMPO_LIMITE_DO_PLACES_MS,
  );
  if (!r.ok) return r;
  const d = detalhesSchema.safeParse(r.dados);
  if (!d.success) return { ok: false, motivo: "desconhecido", detalhe: "resposta do Details fora da forma" };
  return {
    ok: true,
    dados: { website: d.data.websiteUri?.trim() || null, telefone: d.data.nationalPhoneNumber?.trim() || null },
  };
}
