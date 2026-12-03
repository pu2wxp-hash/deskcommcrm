/**
 * O que o detalhe do contato do Bling (`GET /contatos/{id}`) dá à ficha (MP1,
 * D5). Puro.
 *
 * - Endereço: o `endereco.geral`; vai só para as colunas VAZIAS da ficha e dá a
 *   UF da marcação.
 * - Telefones: o celular vai para `phone_number`; um fixo diferente, para
 *   `contact_phones`.
 * - E-mail real: endereço de repasse de marketplace não conta. A regra é o
 *   domínio conter `marketplace.amazon`, `mercadolivre`, `mercadolibre`,
 *   `shopee` ou `magalu`; esse vai para o campo "E-mail de repasse".
 * - Apelido: `fantasia`; na falta, o texto entre parênteses no fim do nome, que
 *   sai do nome.
 */
import { normalizePhoneBR } from "@/lib/channels/phone-variants";

export interface DetalheDoContatoBling {
  id: number;
  nome?: string | null;
  fantasia?: string | null;
  numeroDocumento?: string | null;
  tipo?: string | null;
  telefone?: string | null;
  celular?: string | null;
  email?: string | null;
  emailNotaFiscal?: string | null;
  endereco?: {
    geral?: {
      endereco?: string | null;
      numero?: string | null;
      complemento?: string | null;
      bairro?: string | null;
      cep?: string | null;
      municipio?: string | null;
      uf?: string | null;
    } | null;
  } | null;
}

export interface DadosParaAFicha {
  nome: string | null;
  apelido: string | null;
  celular: string | null;
  fixo: string | null;
  emailReal: string | null;
  emailRepasse: string | null;
  uf: string | null;
  endereco: {
    zip_code: string | null;
    street: string | null;
    number: string | null;
    complement: string | null;
    district: string | null;
    city: string | null;
    state: string | null;
  };
}

const DOMINIOS_DE_REPASSE = ["marketplace.amazon", "mercadolivre", "mercadolibre", "shopee", "magalu"];

export function ehEmailDeRepasse(email: string): boolean {
  const dominio = email.split("@")[1]?.toLowerCase() ?? "";
  return DOMINIOS_DE_REPASSE.some((d) => dominio.includes(d));
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const limpo = (s: string | null | undefined) => {
  const t = (s ?? "").trim();
  return t === "" ? null : t;
};

/** Celular brasileiro: 11 dígitos com DDD e o 9 na frente. */
function ehCelular(e164: string): boolean {
  const d = e164.replace(/\D/g, "");
  return d.startsWith("55") && d.length === 13 && d[4] === "9";
}

export function dadosParaAFicha(d: DetalheDoContatoBling): DadosParaAFicha {
  let nome = limpo(d.nome);
  let apelido = limpo(d.fantasia);
  if (nome) {
    const m = nome.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
    if (m && m[1] && m[2]) {
      nome = m[1].trim() || nome;
      apelido = apelido ?? m[2].trim();
    }
  }

  const numeros = [limpo(d.celular), limpo(d.telefone)]
    .map((t) => (t ? normalizePhoneBR(t) : null))
    .filter((t): t is string => t !== null);
  const celular = numeros.find(ehCelular) ?? null;
  const fixo = numeros.find((n) => n !== celular && !ehCelular(n)) ?? null;

  let emailReal: string | null = null;
  let emailRepasse: string | null = null;
  for (const bruto of [d.email, d.emailNotaFiscal]) {
    const e = limpo(bruto)?.toLowerCase() ?? null;
    if (!e || !EMAIL.test(e)) continue;
    if (ehEmailDeRepasse(e)) emailRepasse = emailRepasse ?? e;
    else emailReal = emailReal ?? e;
  }

  const g = d.endereco?.geral ?? null;
  const uf = limpo(g?.uf)?.toUpperCase() ?? null;
  return {
    nome,
    apelido,
    celular,
    fixo,
    emailReal,
    emailRepasse,
    uf: uf && /^[A-Z]{2}$/.test(uf) ? uf : null,
    endereco: {
      zip_code: limpo(g?.cep)?.replace(/\D/g, "") || null,
      street: limpo(g?.endereco),
      number: limpo(g?.numero),
      complement: limpo(g?.complemento),
      district: limpo(g?.bairro),
      city: limpo(g?.municipio),
      state: uf && /^[A-Z]{2}$/.test(uf) ? uf : null,
    },
  };
}

/**
 * Consumidor Final (D4) é ignorado: pelo id que `/contatos/consumidor-final`
 * devolveu, ou pelo nome quando o id ainda não foi lido.
 */
export function ehConsumidorFinal(contato: { id: number; nome?: string | null }, idDoConsumidorFinal: number | null): boolean {
  if (idDoConsumidorFinal !== null && contato.id === idDoConsumidorFinal) return true;
  const n = (contato.nome ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
  return n === "consumidor final";
}
