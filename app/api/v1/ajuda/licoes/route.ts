import { randomUUID } from "node:crypto";

import { z } from "zod";

import { aulasDaTela } from "@/lib/ajuda/aulas";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";

export const dynamic = "force-dynamic";

const consulta = z.object({
  rota: z
    .string()
    .trim()
    .max(300)
    .regex(/^\/app(\/[^?#\s]*)?$/, "rota precisa ser um caminho de /app"),
});

/**
 * GET /api/v1/ajuda/licoes?rota=/app/... — as aulas do curso da tela em que a
 * pessoa está (spec F6 §5.2, botão "Aprenda aqui").
 *
 * Só leitura, sem efeito: fora do portão de suporte e sem auditoria. Piso
 * `viewer`, sem o filtro de menu (`destinosDaInterface`): quem está lendo uma
 * tela vê as aulas dela, porque o filtro do menu é apresentação, não
 * autorização. O conteúdo é o curso do produto, o mesmo para toda organização.
 *
 * Tela sem módulo responde `modulo: null` com 200: o botão já sumiu nesse caso,
 * e o painel aberto antes de o curso mudar diz "Ainda não há aulas para esta tela".
 */
export async function GET(req: Request): Promise<Response> {
  const requestId = req.headers.get("x-request-id") ?? randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "ajuda" });
  if (!authz.ok) return authz.response;

  const lido = consulta.safeParse({ rota: new URL(req.url).searchParams.get("rota") ?? "" });
  if (!lido.success) {
    return fail("validation_failed", "Parâmetro rota inválido.", 422, {
      requestId,
      details: lido.error.flatten().fieldErrors,
    });
  }
  return ok(
    { modulo: aulasDaTela(lido.data.rota) },
    { requestId, headers: { "Cache-Control": "private, max-age=300" } },
  );
}
