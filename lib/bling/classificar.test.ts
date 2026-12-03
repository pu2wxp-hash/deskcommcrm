import { describe, expect, it } from "vitest";

import {
  canalSugerido,
  centavos,
  classificarFicha,
  familiaPadrao,
  fichasVip,
  horaDoPedido,
  marcacoesComVip,
  pedidoConta,
  situacaoConta,
  statusDoPedido,
  type ConfigDaClassificacao,
  type PedidoParaClassificar,
} from "./classificar";
import { documentoDoComprador } from "./documento";
import { ehConsumidorFinal } from "./dados-do-contato";

/** Critério 227 (MP1): um teste por regra da D7. */
const cfg: ConfigDaClassificacao = {
  situacoes: [
    { id: 6, nome: "Em aberto" },
    { id: 9, nome: "Atendido" },
    { id: 12, nome: "Cancelado" },
    { id: 15, nome: "Em andamento" },
    { id: 18, nome: "Venda Agenciada" },
    { id: 21, nome: "Em digitação" },
    { id: 24, nome: "Verificado" },
    { id: 834635, nome: "Em devolução", idHerdado: 9 },
    { id: 900001, nome: "Despachado (personalizada)", idHerdado: 9 },
    { id: 900002, nome: "Aguardando (personalizada)", idHerdado: 6 },
  ],
  marcadas: {},
  mapaLojas: { "1": "ml", "2": "shopee", "3": "loja_propria", "4": "amazon", "0": "ignorar", "5": "pendente" },
  nomesDasLojas: { "1": "ML Principal", "2": "Shopee Loja", "4": "Amazon BR" },
  faixas: { ticketBaixo: 150, ticketAlto: 400 },
  hoje: "2026-12-03",
};

let seq = 1;
function pedido(p: Partial<PedidoParaClassificar> = {}): PedidoParaClassificar {
  return { id: seq++, data: "2026-11-20", total: 100, situacaoId: 9, lojaId: 1, excluido: false, contatoNome: "Maria", ...p };
}

const pf = (pedidos: PedidoParaClassificar[]) => ({ docTipo: "cpf" as const, pessoa: "F" as const, pedidos });

describe("situações (D7)", () => {
  it("Atendido e Verificado contam; as demais padrão não", () => {
    expect(situacaoConta(9, cfg)).toBe(true);
    expect(situacaoConta(24, cfg)).toBe(true);
    for (const id of [6, 12, 15, 18, 21]) expect(situacaoConta(id, cfg), String(id)).toBe(false);
  });

  it("idHerdado: personalizada sem regra segue a herdada", () => {
    expect(situacaoConta(900001, cfg)).toBe(true);
    expect(situacaoConta(900002, cfg)).toBe(false);
    expect(statusDoPedido({ situacaoId: 900001, excluido: false }, cfg)).toBe("fulfilled");
  });

  it("Em devolução não conta e vira refunded, mesmo herdando de Atendido", () => {
    expect(situacaoConta(834635, cfg)).toBe(false);
    expect(statusDoPedido({ situacaoId: 834635, excluido: false }, cfg)).toBe("refunded");
  });

  it("a marcação na tela vence as regras explícitas e o idHerdado", () => {
    const c = { ...cfg, marcadas: { "15": true, "9": false, "834635": true } };
    expect(situacaoConta(15, c)).toBe(true);
    expect(situacaoConta(9, c)).toBe(false);
    expect(situacaoConta(834635, c)).toBe(true);
    // Atendido desmarcado: não conta, então o status não é fulfilled.
    expect(statusDoPedido({ situacaoId: 9, excluido: false }, c)).toBe("pending");
    expect(statusDoPedido({ situacaoId: 15, excluido: false }, c)).toBe("paid");
  });

  it("tradução para orders.status", () => {
    expect(statusDoPedido({ situacaoId: 9, excluido: false }, cfg)).toBe("fulfilled");
    expect(statusDoPedido({ situacaoId: 24, excluido: false }, cfg)).toBe("paid");
    expect(statusDoPedido({ situacaoId: 12, excluido: false }, cfg)).toBe("cancelled");
    expect(statusDoPedido({ situacaoId: 9, excluido: true }, cfg)).toBe("cancelled");
    for (const id of [6, 15, 18, 21, 777]) expect(statusDoPedido({ situacaoId: id, excluido: false }, cfg)).toBe("pending");
  });
});

describe("pedido (D5, D6, D7)", () => {
  it("total 0 não conta", () => {
    expect(pedidoConta(pedido({ total: 0 }), cfg)).toBe(false);
  });

  it("loja própria, sem loja, Ignorar e pendente não contam", () => {
    for (const lojaId of [3, 0, 5, 99]) expect(pedidoConta(pedido({ lojaId }), cfg), String(lojaId)).toBe(false);
  });

  it("total_cents de 160,65 dá 16065, e ordered_at é a data às 12h de Brasília", () => {
    expect(centavos(160.65)).toBe(16065);
    expect(centavos(0.1 + 0.2)).toBe(30);
    expect(new Date(horaDoPedido("2026-12-02")).toISOString()).toBe("2026-12-02T15:00:00.000Z");
  });

  it("canal sugerido pelo tipo e pelo agrupador (D6)", () => {
    expect(canalSugerido({ lojaId: 0 })).toBe("ignorar");
    expect(canalSugerido({ lojaId: 1, tipo: "MercadoLivre" })).toBe("ml");
    expect(canalSugerido({ lojaId: 1, tipo: "Shopee" })).toBe("shopee");
    expect(canalSugerido({ lojaId: 1, tipo: "Amazon" })).toBe("amazon");
    expect(canalSugerido({ lojaId: 1, tipo: "MagazineLuiza" })).toBe("magalu");
    expect(canalSugerido({ lojaId: 1, tipo: "Netshoes", agrupador: 3 })).toBe("outro");
    expect(canalSugerido({ lojaId: 1, tipo: "Nuvemshop", agrupador: 1 })).toBe("loja_propria");
  });
});

describe("documento (D4)", () => {
  it("CPF válido, inválido, CNPJ alfanumérico, sem documento e estrangeiro", () => {
    const cpf = documentoDoComprador({ numeroDocumento: "529.982.247-25", tipoPessoa: "F", contatoId: 1 });
    expect(cpf.tipo).toBe("cpf");
    expect(cpf.cpfHash).toBe(cpf.docHash);
    expect(cpf.cpf).toBe("52998224725");
    expect(documentoDoComprador({ numeroDocumento: "529.982.247-24", contatoId: 2 }).tipo).toBe("doc_invalido");
    const cnpj = documentoDoComprador({ numeroDocumento: "12.ABC.345/01DE-35", tipoPessoa: "J", contatoId: 3 });
    expect(cnpj.tipo).toBe("cnpj");
    expect(cnpj.cnpj).toBe("12ABC34501DE35");
    expect(documentoDoComprador({ numeroDocumento: "", tipoPessoa: "F", contatoId: 4 }).tipo).toBe("sem_documento");
    expect(documentoDoComprador({ numeroDocumento: "X123", tipoPessoa: "E", contatoId: 5 }).tipo).toBe("estrangeiro");
  });

  it("sem documento: um comprador por contato do Bling (doc_hash diferente por contato)", () => {
    const a = documentoDoComprador({ numeroDocumento: null, contatoId: 10 });
    const b = documentoDoComprador({ numeroDocumento: null, contatoId: 11 });
    expect(a.docHash).not.toBe(b.docHash);
  });

  it("Consumidor Final é reconhecido e ignorado", () => {
    expect(ehConsumidorFinal({ id: 50, nome: "Consumidor Final" }, null)).toBe(true);
    expect(ehConsumidorFinal({ id: 50, nome: "Maria" }, 50)).toBe(true);
    expect(ehConsumidorFinal({ id: 51, nome: "Maria" }, 50)).toBe(false);
  });
});

describe("classificação por ficha (D7)", () => {
  it("dois pedidos no mesmo dia são uma compra; ticket médio é por compra", () => {
    const c = classificarFicha({ compradores: [pf([pedido({ total: 100 }), pedido({ total: 60 }), pedido({ data: "2026-10-01", total: 40 })])], temContato: false }, cfg);
    expect(c.compras).toBe(2);
    expect(c.pedidos).toBe(3);
    expect(c.gasto).toBe(200);
    expect(c.ticket).toBe(100);
    expect(c.marcacoes).toContain("mkt:recorrente");
    expect(c.campos?.bling_primeira_compra).toBe("2026-10-01");
    expect(c.campos?.bling_ultima_compra).toBe("2026-11-20");
  });

  it("só pedidos que não contam: sem-compra e campos limpos", () => {
    const c = classificarFicha({ compradores: [pf([pedido({ situacaoId: 12 }), pedido({ total: 0 })])], temContato: true }, cfg);
    expect(c.conta).toBe(false);
    expect(c.marcacoes).toEqual(["mkt", "mkt:sem-compra"]);
    expect(c.campos).toBeNull();
  });

  it("sem documento: fica fora de único/recorrente e leva mkt:sem-documento", () => {
    const c = classificarFicha({ compradores: [{ docTipo: "sem_documento", pessoa: "F", pedidos: [pedido(), pedido({ data: "2026-01-01" })] }], temContato: false }, cfg);
    expect(c.marcacoes).toContain("mkt:sem-documento");
    expect(c.marcacoes).toContain("mkt:pf");
    expect(c.marcacoes).not.toContain("mkt:recorrente");
    expect(c.marcacoes).not.toContain("mkt:unico");
    expect(c.documentoValido).toBe(false);
  });

  it("228: o mesmo CPF no Mercado Livre e na Shopee vira uma ficha com mkt:ml e mkt:shopee", () => {
    const c = classificarFicha({ compradores: [pf([pedido({ lojaId: 1 }), pedido({ lojaId: 2, data: "2026-09-01" })])], temContato: true }, cfg);
    expect(c.marcacoes).toEqual(expect.arrayContaining(["mkt", "mkt:ml", "mkt:shopee", "mkt:pf", "mkt:recorrente", "mkt:com-contato"]));
    expect(c.campos?.bling_marketplaces).toEqual(["Mercado Livre", "Shopee"]);
    expect(c.campos?.bling_contas).toBe("ML Principal, Shopee Loja");
  });

  it("dois compradores na mesma ficha (MEI PF e PJ): somados, com mkt:pf e mkt:pj", () => {
    const c = classificarFicha({
      compradores: [pf([pedido({ total: 100 })]), { docTipo: "cnpj", pessoa: "J", pedidos: [pedido({ data: "2026-06-01", total: 500, lojaId: 4 })] }],
      temContato: false,
    }, cfg);
    expect(c.gasto).toBe(600);
    expect(c.compras).toBe(2);
    expect(c.marcacoes).toEqual(expect.arrayContaining(["mkt:pf", "mkt:pj", "mkt:recorrente", "mkt:ml", "mkt:amazon"]));
  });

  it("troca de contato: o pedido sai de uma ficha e entra na outra; a que fica sem compra é recalculada", () => {
    const movido = pedido({ total: 80 });
    const antes = classificarFicha({ compradores: [pf([movido])], temContato: false }, cfg);
    expect(antes.conta).toBe(true);
    const velha = classificarFicha({ compradores: [pf([])], temContato: false }, cfg);
    const nova = classificarFicha({ compradores: [pf([movido, pedido({ data: "2026-01-02" })])], temContato: false }, cfg);
    expect(velha.marcacoes).toEqual(["mkt", "mkt:sem-compra"]);
    expect(nova.compras).toBe(2);
  });

  it("recência, faixas de ticket, UF e nome do pedido mais recente", () => {
    const c = classificarFicha({
      compradores: [pf([
        pedido({ data: "2025-01-10", total: 500, uf: "rj", contatoNome: "Antigo" }),
        pedido({ data: "2026-01-10", total: 500, uf: "SP", contatoNome: "Recente" }),
      ])],
      temContato: false,
    }, cfg);
    expect(c.marcacoes).toContain("mkt:181-365d");
    expect(c.marcacoes).toContain("mkt:ticket-400-mais");
    expect(c.marcacoes).toContain("mkt:uf-sp");
    expect(c.nome).toBe("Recente");
    const barato = classificarFicha({ compradores: [pf([pedido({ data: "2026-11-01", total: 150 })])], temContato: false }, cfg);
    expect(barato.marcacoes).toContain("mkt:ate-90d");
    expect(barato.marcacoes).toContain("mkt:ticket-ate-150");
    expect(barato.marcacoes).toContain("mkt:unico");
    const meio = classificarFicha({ compradores: [pf([pedido({ data: "2026-07-01", total: 250 })])], temContato: false }, cfg);
    expect(meio.marcacoes).toContain("mkt:ticket-150-400");
    expect(meio.marcacoes).toContain("mkt:91-180d");
    const velho = classificarFicha({ compradores: [pf([pedido({ data: "2024-01-01" })])], temContato: false }, cfg);
    expect(velho.marcacoes).toContain("mkt:mais-de-1-ano");
  });

  it("famílias: até 4, das mais frequentes; sem categoria vira sem-categoria", () => {
    const c = classificarFicha({
      compradores: [pf([
        pedido({ familias: ["a", "b", "c"] }),
        pedido({ familias: ["a", "d", "e"] }),
        pedido({ familias: ["a", "b"] }),
      ])],
      temContato: false,
    }, cfg);
    expect(c.marcacoes.filter((m) => m.startsWith("mkt:f-"))).toEqual(["mkt:f-a", "mkt:f-b", "mkt:f-c", "mkt:f-d"]);
    expect(familiaPadrao("")).toBe("sem-categoria");
    expect(familiaPadrao("Acessórios Automotivos & Peças de Reposição Gerais")).toBe("acessorios-automotivos-pecas-d");
  });
});

describe("VIP (D7)", () => {
  const fichas = (n: number, empate = false) =>
    Array.from({ length: n }, (_, i) => ({ id: `f${i}`, gasto: empate && i === 3 ? 1000 - 2 : 1000 - i, documentoValido: true, conta: true }));

  it("19 fichas: nenhum VIP", () => {
    expect(fichasVip(fichas(19)).size).toBe(0);
  });

  it("25 fichas: ceil(10%) = 3, mais quem empata com o terceiro", () => {
    expect([...fichasVip(fichas(25))].sort()).toEqual(["f0", "f1", "f2"]);
    // f3 gasta 998 = o mesmo do terceiro (f2): entra pelo empate.
    expect([...fichasVip(fichas(25, true))].sort()).toEqual(["f0", "f1", "f2", "f3"]);
  });

  it("sem documento ou sem compra não entra nem conta para o mínimo", () => {
    const lista = [...fichas(19), { id: "x", gasto: 99999, documentoValido: false, conta: true }];
    expect(fichasVip(lista).size).toBe(0);
  });

  it("mkt:vip só entra em ficha com compra", () => {
    const c = classificarFicha({ compradores: [pf([pedido()])], temContato: false }, cfg);
    expect(marcacoesComVip(c, true)).toContain("mkt:vip");
  });
});
