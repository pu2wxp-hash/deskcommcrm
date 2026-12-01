"use server";

import { z } from "zod";

import { iniciarEntradaComProvedor } from "@/lib/auth/entrada-com-provedor";

export type EntrarComProvedorResult =
  /** A tela navega para `url` com `window.location.assign` (o mesmo motivo de `signInWithGoogle`). */
  | { ok: true; url: string }
  | { ok: false; error: "provedor_desconhecido" | "provedor_indisponivel" | "erro_inesperado" };

const entrada = z.object({
  slug: z.string().max(64),
  next: z.string().max(2048).optional(),
  idioma: z.string().max(32).optional(),
  fuso: z.string().max(64).optional(),
});

/**
 * "Entrar com <provedor próprio>" — a METADE DE IDA, pelo botão de `/login` (F3 §5.4).
 *
 * O núcleo é `iniciarEntradaComProvedor` (lista → emissor → `signInWithOAuth`),
 * o mesmo da rota de um clique. Devolve a URL em vez de chamar `redirect()` pelo
 * motivo escrito em `signInWithGoogle.ts`: com o Supabase no mesmo domínio, o
 * `redirect()` de server action vira navegação interna do Next e a tela para.
 *
 * Sem auditoria e sem limite de tentativas, pela mesma doutrina da
 * `signInWithGoogle`: a ida não fala com o GoTrue (o auth-js monta a URL
 * localmente), ninguém provou nada ainda, e uma linha por chamada anônima numa
 * tabela append-only seria escrita ilimitada. Quem audita é a volta.
 */
export async function entrarComProvedor(input: unknown): Promise<EntrarComProvedorResult> {
  const forma = entrada.safeParse(input);
  if (!forma.success) return { ok: false, error: "provedor_desconhecido" };
  const resultado = await iniciarEntradaComProvedor(forma.data);
  if (resultado.ok) return { ok: true, url: resultado.url };
  return { ok: false, error: resultado.error };
}
