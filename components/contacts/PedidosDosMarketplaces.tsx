"use client";

import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";

import { Button } from "@/components/ui/button";
import { useLocaleDeData } from "@/hooks/i18n/useLocaleDeData";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { PedidoDoMarketplace } from "@/lib/bling/pedido-da-ficha";

/**
 * "Pedidos dos marketplaces (Bling)" na ficha do contato (MP1, D8).
 *
 * Os pedidos que a integração com o Bling trouxe (`orders`, pela data do
 * pedido), SEPARADOS de "Últimas compras", que são negócios ganhos. Contato
 * sem pedido do Bling não desenha a seção — um bloco vazio leria como tela
 * quebrada, não como "não comprou no marketplace".
 */
export function PedidosDosMarketplaces({
  pedidos,
  erro = false,
  onTentarDeNovo,
}: {
  pedidos: PedidoDoMarketplace[];
  erro?: boolean;
  onTentarDeNovo?: () => void;
}) {
  const t = useT();
  const localeDaData = useLocaleDeData();
  if (erro) {
    return (
      <section data-testid="pedidos-dos-marketplaces">
        <h3 className="text-xs font-semibold text-text">{t("Pedidos dos marketplaces (Bling)")}</h3>
        <div className="mt-2 space-y-1">
          <p className="text-xs text-error-fg">{t("Não consegui ler os pedidos.")}</p>
          {onTentarDeNovo && (
            <Button size="sm" variant="outline" onClick={onTentarDeNovo}>
              {t("Tentar de novo")}
            </Button>
          )}
        </div>
      </section>
    );
  }
  if (pedidos.length === 0) return null;
  return (
    <section data-testid="pedidos-dos-marketplaces">
      <h3 className="text-xs font-semibold text-text">{t("Pedidos dos marketplaces (Bling)")}</h3>
      <ul className="mt-2 divide-y divide-border rounded-md border border-border">
        {pedidos.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
            <div className="min-w-0">
              <p className="font-medium text-text">
                {format(new Date(p.ordered_at), "dd/MM/yyyy", { locale: localeDaData })}
                {p.marketplace ? ` · ${p.marketplace}` : ""}
                {p.numero ? ` · #${p.numero}` : ""}
              </p>
              {p.conta && <p className="text-muted-foreground">{p.conta}</p>}
            </div>
            <span className="tabular-nums text-text">
              {dinheiro(p.total_cents, p.currency)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A seção com a leitura: o que a ficha monta. */
export function PedidosDosMarketplacesDoContato({ contactId }: { contactId: string }) {
  const q = useQuery({
    queryKey: ["contact-pedidos-bling", contactId],
    staleTime: 60_000,
    queryFn: async ({ signal }): Promise<PedidoDoMarketplace[]> =>
      (await apiClient.get<{ data: PedidoDoMarketplace[] }>(`/api/v1/contacts/${contactId}/pedidos-bling`, { signal })).data,
  });
  if (q.isLoading) return null;
  return <PedidosDosMarketplaces pedidos={q.data ?? []} erro={q.isError} onTentarDeNovo={() => void q.refetch()} />;
}

function dinheiro(cents: number, moeda: string): string {
  try {
    return new Intl.NumberFormat("pt-BR", { style: "currency", currency: moeda || "BRL" }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${moeda}`;
  }
}
