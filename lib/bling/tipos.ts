/**
 * Formas das respostas do Bling (API v3) que a integração lê (MP1, D5). Zod
 * em todo dado externo; tolerante a campo novo (`passthrough` implícito do
 * `z.object` sem `strict`) e a número que chega como texto.
 */
import { z } from "zod";

const numero = z.coerce.number();
const idNumerico = z.coerce.number().int();
const textoOpcional = z.string().nullish();

export const pedidoDaListagemSchema = z.object({
  id: idNumerico,
  numero: z.union([z.string(), z.number()]).nullish(),
  numeroLoja: z.union([z.string(), z.number()]).nullish(),
  data: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
  total: numero.nullish(),
  totalProdutos: numero.nullish(),
  contato: z
    .object({
      id: idNumerico,
      nome: textoOpcional,
      tipoPessoa: textoOpcional,
      numeroDocumento: textoOpcional,
    })
    .nullish(),
  situacao: z.object({ id: idNumerico, valor: z.coerce.number().nullish() }).nullish(),
  loja: z.object({ id: idNumerico.nullish() }).nullish(),
});
export type PedidoDaListagem = z.infer<typeof pedidoDaListagemSchema>;

export const listagemDePedidosSchema = z.object({ data: z.array(pedidoDaListagemSchema) });

export const itemDoPedidoSchema = z.object({
  descricao: textoOpcional,
  quantidade: numero.nullish(),
  valor: numero.nullish(),
  produto: z.object({ id: idNumerico.nullish() }).nullish(),
});

export const detalheDoPedidoSchema = pedidoDaListagemSchema.extend({
  itens: z.array(itemDoPedidoSchema).nullish(),
  transporte: z.object({ frete: numero.nullish() }).nullish(),
  desconto: z.object({ valor: numero.nullish(), unidade: textoOpcional }).nullish(),
  intermediador: z.object({ cnpj: textoOpcional, nomeUsuario: textoOpcional }).nullish(),
});
export type DetalheDoPedido = z.infer<typeof detalheDoPedidoSchema>;

const enderecoSchema = z.object({
  endereco: textoOpcional,
  numero: textoOpcional,
  complemento: textoOpcional,
  bairro: textoOpcional,
  cep: textoOpcional,
  municipio: textoOpcional,
  uf: textoOpcional,
});

export const detalheDoContatoSchema = z.object({
  id: idNumerico,
  nome: textoOpcional,
  fantasia: textoOpcional,
  numeroDocumento: textoOpcional,
  tipo: textoOpcional,
  telefone: textoOpcional,
  celular: textoOpcional,
  email: textoOpcional,
  emailNotaFiscal: textoOpcional,
  endereco: z.object({ geral: enderecoSchema.nullish() }).nullish(),
});

export const listagemDeContatosSchema = z.object({
  data: z.array(z.object({ id: idNumerico, nome: textoOpcional, numeroDocumento: textoOpcional })),
});

export const canalDeVendaSchema = z.object({
  id: idNumerico,
  descricao: textoOpcional,
  tipo: textoOpcional,
  situacao: z.coerce.number().nullish(),
});
export const listagemDeCanaisSchema = z.object({ data: z.array(canalDeVendaSchema) });
export const tiposDeCanalSchema = z.object({
  data: z.array(z.object({ nome: textoOpcional, tipo: z.string(), agrupador: z.coerce.number().nullish() })),
});

export const situacoesDoModuloSchema = z.object({
  data: z.array(z.object({ id: idNumerico, nome: z.string(), idHerdado: z.coerce.number().nullish() })),
});
export const modulosSchema = z.object({
  data: z.array(z.object({ id: idNumerico, nome: textoOpcional })),
});

export const produtoSchema = z.object({
  id: idNumerico,
  nome: textoOpcional,
  categoria: z.object({ id: idNumerico.nullish() }).nullish(),
  variacao: z
    .object({ produtoPai: z.object({ id: idNumerico.nullish() }).nullish() })
    .nullish(),
});
export type ProdutoDoBling = z.infer<typeof produtoSchema>;

export const categoriasSchema = z.object({
  data: z.array(z.object({ id: idNumerico, descricao: textoOpcional })),
});

export const empresaSchema = z.object({ data: z.object({ id: z.union([z.string(), z.number()]).transform(String), nome: textoOpcional }) });

export const tokenSchema = z.object({
  access_token: z.string().min(20),
  refresh_token: z.string().min(20).optional(),
  expires_in: z.coerce.number().int().positive().default(21600),
});

/** Envelope `{ data: {...} }` de um GET por id. */
export const envelope = <T extends z.ZodTypeAny>(s: T) => z.object({ data: s });
