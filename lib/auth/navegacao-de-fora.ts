import type { NextRequest } from "next/server";

/**
 * Navegação de documento cujo initiator NÃO é o nosso site — a única em que o
 * cookie Strict some. Sem `Sec-Fetch-*` (navegador antigo) não há como saber:
 * segue o redirect de sempre.
 *
 * Mora aqui (e não dentro de `proxy.ts`) porque tem dois leitores: o `proxy`, que
 * responde a ponte a quem chega de fora sem sessão visível, e a rota de um clique
 * `/auth/entrar/[slug]` (F3 §5.5), que precisa decidir a MESMA coisa antes de
 * perguntar pela sessão. Duas cópias divergiriam no primeiro ajuste.
 */
export function navegacaoDeFora(request: Pick<NextRequest, "method" | "headers">): boolean {
  if (request.method !== "GET") return false;
  if (request.headers.get("sec-fetch-mode") !== "navigate") return false;
  const site = request.headers.get("sec-fetch-site");
  return site === "none" || site === "cross-site";
}
