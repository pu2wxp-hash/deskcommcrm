import { NextResponse, type NextRequest } from "next/server";

import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail } from "@/lib/api/wrappers";
import { iniciarEntradaComProvedor } from "@/lib/auth/entrada-com-provedor";
import { navegacaoDeFora } from "@/lib/auth/navegacao-de-fora";
import { respostaDePonte } from "@/lib/auth/ponte-de-volta";
import { provedorProprio } from "@/lib/auth/provedores-proprios";
import { safeNext } from "@/lib/auth/safe-next";
import { marcaDaSaida } from "@/lib/branding/saida";
import { env } from "@/lib/env";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { createClient } from "@/lib/supabase/server";

/** Teto por IP: a rota é pública e cada chamada pode ir à lista e à descoberta. */
const TETO_POR_IP = 30;
const JANELA_SEGUNDOS = 60;

function semCache(res: NextResponse): NextResponse {
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}

/**
 * GET /auth/entrar/[slug] — o CLIQUE ÚNICO (F3 §5.5).
 *
 * O outro sistema (o provedor) põe no menu dele um atalho para cá. Quem clica
 * cai no CRM já logado: se há sessão, vai direto para o destino; se não há, sai
 * para o `/authorize` do provedor, que — com a pessoa já logada lá — devolve sem
 * pedir nada.
 *
 * ── Por que é pública (`lib/auth/public-paths.ts`) ──────────────────────────
 *
 * Quem chega aqui sem sessão é justamente o caso que a rota resolve: o `proxy`
 * mandaria para `/login` antes. "Público" quer dizer "o proxy não decide": a
 * sessão é lida AQUI, com `getUser()`, e a identidade de quem sai para o provedor
 * só vira sessão na volta, pelo `code` assinado pelo GoTrue.
 *
 * ── A ponte, só para chegada de outro site ──────────────────────────────────
 *
 * Chegada de OUTRO site (`Sec-Fetch-Site` = `cross-site` ou `none`) não traz o
 * cookie de sessão `Strict`, então perguntar pela sessão daria "não há" para
 * quem está logado. A resposta é a ponte (`respostaDePonte`): um documento nosso
 * que refaz a navegação como same-origin — a regra é a do `proxy`
 * (`navegacaoDeFora`). Chegada do MESMO site (o caso de um provedor em
 * subdomínio irmão) já traz o cookie e segue direto.
 *
 * ── Login CSRF, aceito de propósito ─────────────────────────────────────────
 *
 * Um site de fora pode apontar para cá e fazer o navegador entrar na conta em
 * que ele mesmo já está no provedor. É a conta da própria pessoa, e o login do
 * provedor resiste a CSRF; a especificação aceita.
 */
export async function GET(request: NextRequest, contexto: { params: Promise<{ slug: string }> }): Promise<Response> {
  const ip = ipDoCliente(request.headers) ?? "sem-ip";
  const limite = await checkRateLimit(`auth-entrar:${ip}`, TETO_POR_IP, JANELA_SEGUNDOS);
  if (!limite.allowed) {
    return semCache(
      fail("rate_limited", "Muitas tentativas. Tente de novo em instantes.", 429, {
        requestId: request.headers.get("x-request-id") ?? undefined,
        headers: { "Retry-After": String(JANELA_SEGUNDOS) },
      }),
    );
  }

  const { slug } = await contexto.params;
  const provedor = await provedorProprio(slug);
  if (!provedor) {
    return semCache(
      fail("not_found", "Não encontrado.", 404, { requestId: request.headers.get("x-request-id") ?? undefined }),
    );
  }

  const next = safeNext(request.nextUrl.searchParams.get("next"), "/app");

  if (navegacaoDeFora(request)) {
    const marca = await marcaDaSaida(null);
    const volta = `/auth/entrar/${provedor.slug}${next !== "/app" ? `?next=${encodeURIComponent(next)}` : ""}`;
    return respostaDePonte(volta, marca.nome, "Abrindo…");
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) return semCache(NextResponse.redirect(new URL(next, env.NEXT_PUBLIC_APP_URL)));

  const resultado = await iniciarEntradaComProvedor({
    slug: provedor.slug,
    next,
    // Sem pistas de idioma e fuso: não houve tela nossa antes do clique. A volta
    // ainda lê o `Accept-Language` do navegador (`/auth/callback`).
    idioma: null,
    fuso: null,
  });
  if (resultado.ok) return semCache(NextResponse.redirect(resultado.url));

  const erro = resultado.error === "provedor_indisponivel" ? "provedor_indisponivel" : "entrada_com_provedor";
  return semCache(
    NextResponse.redirect(new URL(`/login?error=${erro}&provedor=${encodeURIComponent(provedor.slug)}`, env.NEXT_PUBLIC_APP_URL)),
  );
}
