/**
 * Integrações › Bling (MP1, D12): conexão, ensaio e importação, mapas de lojas
 * e situações, progresso, "Levar ao funil" e compradores ignorados. Só admin:
 * as rotas que a tela chama exigem admin, e mostrar a outro papel seria
 * oferecer botão morto.
 */
import { Suspense } from "react";

import { loadAuthUser, resolveActiveOrg } from "@/lib/auth/server";
import { filtroDaUrl } from "@/lib/contacts/filtro-da-url";
import { traduzir } from "@/lib/i18n/dicionario";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { Storefront } from "@/lib/ui/icons";

import { TelaDoBling } from "./_client";

export const dynamic = "force-dynamic";

// `?tag=`/`?modo=` chegam do botão "Levar ao funil" da lista de Contatos e
// preenchem o formulário com o filtro de marcações que a lista tinha.
export default async function BlingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filtro = filtroDaUrl(await searchParams);
  const user = await loadAuthUser();
  const org = user ? await resolveActiveOrg(user) : null;
  const t = (texto: string) => traduzir(texto, normalizarIdioma(user?.locale ?? null));
  const admin = org?.role === "admin";

  return (
    <div className="mx-auto max-w-3xl space-y-6 p-6">
      <header className="flex items-start gap-4">
        <div className="rounded-md border border-border bg-surface p-3">
          <Storefront size={28} weight="duotone" className="text-muted-foreground" />
        </div>
        <div>
          <h1 className="text-xl font-semibold">{t("Bling — compradores dos marketplaces")}</h1>
          <p className="text-sm text-muted-foreground">
            {t("Lê os pedidos do Bling e cria uma ficha para cada comprador do Mercado Livre, da Shopee, da Amazon e da Magalu, com marcações e campos. Nada é escrito no Bling.")}
          </p>
        </div>
      </header>
      {admin ? (
        <Suspense fallback={null}>
          <TelaDoBling funilInicial={filtro.tags.length > 0 ? { marcacoes: filtro.tags, modo: filtro.modo ?? "e" } : undefined} />
        </Suspense>
      ) : (
        <p className="text-sm text-muted-foreground">{t("Só quem administra a organização configura esta integração.")}</p>
      )}
    </div>
  );
}
