/**
 * `companies.contatos_extras` — todo contato achado pelo enriquecimento (MP1, D11.6).
 *
 * Cada item é `{tipo, valor, origem, encontrado_em}`:
 *   - `tipo`: whatsapp | celular | fixo | email | site;
 *   - `valor`: telefone em E.164 (com o nono dígito), e-mail em minúsculas, site
 *     como URL `http(s)` sem barra final;
 *   - `origem`: receita | maps | site;
 *   - sem repetição por (tipo, valor), até 30 itens (o banco recusa o 31º pelo
 *     CHECK `companies_contatos_extras_lista`), e nada é apagado: a lista só cresce
 *     até o teto e, no teto, o achado novo fica de fora — o que já está lá não sai.
 *
 * Funções puras: quem grava é o chamador, que lê a lista atual, junta e devolve.
 */
import { z } from "zod";

import { normalizePhoneBR } from "@/lib/channels/phone-variants";

export const TIPOS_DE_CONTATO_EXTRA = ["whatsapp", "celular", "fixo", "email", "site"] as const;
export type TipoDeContatoExtra = (typeof TIPOS_DE_CONTATO_EXTRA)[number];

export const ORIGENS_DE_CONTATO_EXTRA = ["receita", "maps", "site"] as const;
export type OrigemDeContatoExtra = (typeof ORIGENS_DE_CONTATO_EXTRA)[number];

export const TETO_DE_CONTATOS_EXTRAS = 30;

export const contatoExtraSchema = z.object({
  tipo: z.enum(TIPOS_DE_CONTATO_EXTRA),
  valor: z.string().min(1).max(320),
  origem: z.enum(ORIGENS_DE_CONTATO_EXTRA),
  encontrado_em: z.string(),
});
export type ContatoExtra = z.infer<typeof contatoExtraSchema>;

/** O que um coletor achou, antes de normalizar e datar. */
export interface Achado {
  tipo: TipoDeContatoExtra;
  valor: string;
  origem: OrigemDeContatoExtra;
}

/** Celular brasileiro em E.164 com o nono dígito: +55 DD 9XXXXXXXX. */
export function ehCelularBR(e164: string): boolean {
  return /^\+55[1-9][0-9]9[0-9]{8}$/.test(e164);
}

/** Fixo brasileiro em E.164: +55 DD [2-5]XXXXXXX. */
export function ehFixoBR(e164: string): boolean {
  return /^\+55[1-9][0-9][2-5][0-9]{7}$/.test(e164);
}

/** Telefone brasileiro → E.164 canônico, ou `null` quando não é número brasileiro válido. */
export function telefoneBR(bruto: string | null | undefined): string | null {
  if (!bruto) return null;
  const e164 = normalizePhoneBR(bruto);
  if (!e164) return null;
  return ehCelularBR(e164) || ehFixoBR(e164) ? e164 : null;
}

/** Normaliza o valor pelo tipo; `null` = o valor não serve para aquele tipo. */
export function normalizarValor(tipo: TipoDeContatoExtra, bruto: string): string | null {
  const v = bruto.trim();
  if (!v) return null;
  if (tipo === "email") {
    const e = v.toLowerCase();
    return /^[^@\s<>"',;]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(e) && e.length <= 254 ? e : null;
  }
  if (tipo === "site") {
    try {
      const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      if (u.username || u.password) return null;
      const caminho = u.pathname.replace(/\/+$/, "");
      return `${u.protocol}//${u.hostname.toLowerCase()}${u.port ? `:${u.port}` : ""}${caminho}`;
    } catch {
      return null;
    }
  }
  const e164 = telefoneBR(v);
  if (!e164) return null;
  if (tipo === "celular" && !ehCelularBR(e164)) return null;
  if (tipo === "fixo" && !ehFixoBR(e164)) return null;
  return e164;
}

/** A lista que está no banco, lida com tolerância: item fora da forma é ignorado na leitura (nunca apagado). */
export function lerContatosExtras(bruto: unknown): ContatoExtra[] {
  if (!Array.isArray(bruto)) return [];
  const saida: ContatoExtra[] = [];
  for (const item of bruto) {
    const p = contatoExtraSchema.safeParse(item);
    if (p.success) saida.push(p.data);
  }
  return saida;
}

/**
 * Junta os achados à lista atual: normaliza, descarta o repetido por (tipo, valor),
 * preserva tudo o que já estava (inclusive itens que não passariam na leitura) e
 * para no teto. `novos` diz quantos entraram; `mudou` é `novos > 0`.
 */
export function juntarContatosExtras(
  atualBruto: unknown,
  achados: readonly Achado[],
  agora: Date,
): { lista: unknown[]; novos: ContatoExtra[]; mudou: boolean } {
  const atual = Array.isArray(atualBruto) ? [...atualBruto] : [];
  const chaves = new Set(
    atual
      .map((i) => (i && typeof i === "object" ? (i as { tipo?: unknown; valor?: unknown }) : null))
      .filter((i): i is { tipo: unknown; valor: unknown } => i !== null)
      .map((i) => `${String(i.tipo)}|${String(i.valor)}`),
  );
  const novos: ContatoExtra[] = [];
  for (const a of achados) {
    if (atual.length >= TETO_DE_CONTATOS_EXTRAS) break;
    const valor = normalizarValor(a.tipo, a.valor);
    if (!valor) continue;
    const chave = `${a.tipo}|${valor}`;
    if (chaves.has(chave)) continue;
    chaves.add(chave);
    const item: ContatoExtra = { tipo: a.tipo, valor, origem: a.origem, encontrado_em: agora.toISOString() };
    atual.push(item);
    novos.push(item);
  }
  return { lista: atual, novos, mudou: novos.length > 0 };
}

/** Telefone (de um tipo de telefone) → o tipo pelo número: celular ou fixo. */
export function tipoDoTelefone(e164: string): "celular" | "fixo" | null {
  if (ehCelularBR(e164)) return "celular";
  if (ehFixoBR(e164)) return "fixo";
  return null;
}
