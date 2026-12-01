/**
 * A IDA de "Entrar com <provedor próprio>" (F3 §5.4) — um núcleo só para os dois
 * caminhos que a iniciam: o botão de `/login` (`entrarComProvedor`, server
 * action) e o clique único `GET /auth/entrar/[slug]`.
 *
 * Os três passos da especificação, nesta ordem:
 *
 *  1. o `slug` é conferido contra a lista (`provedorProprio`) — fora dela, nada;
 *  2. o emissor é conferido (`emissorDePe`, GET na descoberta, 2 s, "ok" por
 *     30 s). O GoTrue guarda a descoberta em cache por 1 h e, com o provedor
 *     parado, mandaria a pessoa para fora do CRM sem volta;
 *  3. `signInWithOAuth({ provider: 'custom:'+slug, … })` monta o `/authorize` do
 *     GoTrue com o `code_challenge` do PKCE, e o verificador vai para um cookie
 *     `Lax` (a volta é navegação de outro site — mesmo motivo da entrada com
 *     Google, `createClientDeEntradaComGoogle`).
 *
 * É a generalização de `signInWithGoogle` + `lib/auth/entrada-com-google.ts`:
 * mesma URL de retorno (`/auth/callback`), mesmas pistas de idioma e fuso, e
 * `provedor=<slug>` para a volta saber de quem é. O convite não viaja (D5).
 */
import { urlDeRetornoDoGoogle } from "@/lib/auth/entrada-com-google";
import { ESCOPOS_DO_PROVEDOR } from "@/lib/auth/provedores-proprios-esquema";
import { emissorDePe, PREFIXO_DO_PROVEDOR, provedorProprio } from "@/lib/auth/provedores-proprios";
import { env } from "@/lib/env";
import { createClientDeEntradaComProvedor } from "@/lib/supabase/server";

export interface PedidoDeEntrada {
  slug: string;
  next?: string | null;
  idioma?: string | null;
  fuso?: string | null;
}

export type ResultadoDaEntrada =
  | { ok: true; url: string; nome: string }
  /** `provedor_desconhecido` = fora da lista; quem chama responde 404 / recusa genérica. */
  | { ok: false; error: "provedor_desconhecido" }
  /** O emissor não respondeu: a tela diz "<nome> está fora do ar agora". */
  | { ok: false; error: "provedor_indisponivel"; nome: string }
  | { ok: false; error: "erro_inesperado"; nome: string };

export async function iniciarEntradaComProvedor(pedido: PedidoDeEntrada): Promise<ResultadoDaEntrada> {
  const provedor = await provedorProprio(pedido.slug);
  if (!provedor) return { ok: false, error: "provedor_desconhecido" };

  if (!(await emissorDePe(provedor))) {
    return { ok: false, error: "provedor_indisponivel", nome: provedor.nome };
  }

  const supabase = await createClientDeEntradaComProvedor();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: `${PREFIXO_DO_PROVEDOR}${provedor.slug}`,
    options: {
      redirectTo: urlDeRetornoDoGoogle(env.NEXT_PUBLIC_APP_URL, {
        next: pedido.next,
        idioma: pedido.idioma,
        fuso: pedido.fuso,
        provedor: provedor.slug,
      }),
      scopes: ESCOPOS_DO_PROVEDOR.join(" "),
    },
  });

  if (error || !data?.url) return { ok: false, error: "erro_inesperado", nome: provedor.nome };
  return { ok: true, url: data.url, nome: provedor.nome };
}
