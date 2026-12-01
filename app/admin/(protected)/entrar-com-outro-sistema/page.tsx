import { notFound } from "next/navigation";

import { loadAuthUser } from "@/lib/auth/server";
import { provedoresDoAdmin } from "@/lib/auth/provedores-proprios";
import { env } from "@/lib/env";

import { FormularioDeProvedores } from "./_form";

export const metadata = { title: "Entrar com outro sistema" };
export const dynamic = "force-dynamic";

/**
 * `/admin/entrar-com-outro-sistema` — PROVEDORES DE ENTRADA PRÓPRIOS (F3 §5.3).
 *
 * O dono da instalação cadastra no GoTrue um provedor OpenID Connect — outro
 * sistema que já tem as contas das pessoas — e a tela de entrar passa a mostrar
 * "Entrar com <nome>". Quem já tem conta aqui liga a dela em Perfil › Contas
 * conectadas; a ligação a conta existente é decidida no banco (migration 9510).
 *
 * ── Por que `/admin`, e não `/app/settings` ─────────────────────────────────
 *
 * O objeto é a INSTALAÇÃO: o provedor vale para a tela de entrar de todas as
 * empresas, e o endereço de volta sai do Supabase da instalação. Irmã de
 * `/admin/google` e `/admin/cadastro`, com o mesmo `notFound()` local.
 *
 * O segredo NÃO VOLTA: a lista não traz `client_id` nem segredo (o GoTrue nem
 * devolve o segredo). Para trocar, remover e cadastrar de novo (fora da F3).
 */
export default async function Page() {
  const usuario = await loadAuthUser();
  if (!usuario?.is_platform_admin) notFound();

  const provedores = await provedoresDoAdmin();
  // O endereço que o outro sistema precisa ter cadastrado: `API_EXTERNAL_URL` +
  // `/callback` do GoTrue, que no kit é a URL pública do Supabase + `/auth/v1`.
  const enderecoDeVolta = `${env.NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, "")}/auth/v1/callback`;

  return <FormularioDeProvedores provedoresIniciais={provedores} enderecoDeVolta={enderecoDeVolta} />;
}
