/**
 * O documento do comprador (MP1, D4). Puro: não toca banco nem rede.
 *
 * - CPF: 11 dígitos com dígito verificador. `cpf_hash` é o `hashCpf` do CRM, e
 *   o `doc_hash` do comprador é o mesmo valor (um comprador por CPF na conta).
 * - CNPJ: `normalizeCnpj` (aceita o alfanumérico), guardado em claro como em
 *   `companies.normalized_cnpj`; `doc_hash` = SHA-256 do CNPJ normalizado.
 * - Sem documento, inválido ou estrangeiro: um comprador por contato do Bling,
 *   e o `doc_hash` é o SHA-256 de `contato:<id>`.
 */
import { createHash } from "node:crypto";

import { hashCpf } from "@/lib/contacts/cpf";
import { normalizeCnpj } from "@/lib/crm-b2b/normalize";
import { isValidCpf } from "@/lib/legal/perfil-do-pais";

export type TipoDeDocumento = "cpf" | "cnpj" | "sem_documento" | "doc_invalido" | "estrangeiro";

export interface DocumentoDoComprador {
  tipo: TipoDeDocumento;
  docHash: string;
  /** Só no CPF: os 11 dígitos, para `encrypt_cpf`. Nunca é gravado em claro. */
  cpf: string | null;
  cpfHash: string | null;
  cnpj: string | null;
  /** F, J ou E, pelo documento; sem documento, pelo tipo de pessoa do Bling. */
  pessoa: "F" | "J" | "E" | null;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function pessoaDoBling(tipo: unknown): "F" | "J" | "E" | null {
  const t = typeof tipo === "string" ? tipo.trim().toUpperCase() : "";
  return t === "F" || t === "J" || t === "E" ? t : null;
}

/** Documento a partir do contato do pedido (`numeroDocumento`, `tipoPessoa`) e do id do contato. */
export function documentoDoComprador(entrada: {
  numeroDocumento?: string | null;
  tipoPessoa?: string | null;
  contatoId: number;
}): DocumentoDoComprador {
  const pessoa = pessoaDoBling(entrada.tipoPessoa);
  const porContato = (tipo: TipoDeDocumento): DocumentoDoComprador => ({
    tipo,
    docHash: sha256(`contato:${entrada.contatoId}`),
    cpf: null,
    cpfHash: null,
    cnpj: null,
    pessoa,
  });
  if (pessoa === "E") return porContato("estrangeiro");
  const bruto = (entrada.numeroDocumento ?? "").trim();
  if (bruto === "") return porContato("sem_documento");
  const soDigitos = bruto.replace(/[.\-/\s]/g, "").toUpperCase();
  if (/^\d{11}$/.test(soDigitos)) {
    if (!isValidCpf(soDigitos)) return porContato("doc_invalido");
    const h = hashCpf(soDigitos);
    return { tipo: "cpf", docHash: h, cpf: soDigitos, cpfHash: h, cnpj: null, pessoa: "F" };
  }
  const cnpj = normalizeCnpj(soDigitos);
  if (cnpj !== null) {
    return { tipo: "cnpj", docHash: sha256(cnpj), cpf: null, cpfHash: null, cnpj, pessoa: "J" };
  }
  return porContato("doc_invalido");
}

/** O documento é útil para VIP e recorrência (D4: sem documento fica fora). */
export function documentoValido(tipo: TipoDeDocumento | "apagado"): boolean {
  return tipo === "cpf" || tipo === "cnpj";
}
