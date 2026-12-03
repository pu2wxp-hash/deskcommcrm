/** Um pedido de marketplace como a ficha do contato o mostra (MP1, D8). Sem dado pessoal. */
export interface PedidoDoMarketplace {
  id: string;
  numero: string | null;
  marketplace: string | null;
  conta: string | null;
  status: string;
  total_cents: number;
  currency: string;
  ordered_at: string;
}
