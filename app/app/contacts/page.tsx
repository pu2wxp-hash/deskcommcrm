import type { Metadata } from "next";
import { filtroDaUrl } from "@/lib/contacts/filtro-da-url";
import { ContactsListClient } from "./_client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Contatos" };

// `?tag=` e `?modo=` abrem a lista já filtrada (atalhos da Integrações › Bling).
export default async function ContactsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filtro = filtroDaUrl(await searchParams);
  return <ContactsListClient tagsIniciais={filtro.tags} modoInicial={filtro.modo} />;
}
