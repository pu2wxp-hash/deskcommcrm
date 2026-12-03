/**
 * A ficha do contato principal da empresa no enriquecimento (MP1, D11.4).
 *
 *   - **Contato principal:** o decisor marcado como principal em `company_people`
 *     (pela pessoa), senão a ficha mais antiga ligada por `contacts.company_id`. A
 *     mesma ordem da parte A (`lib/bling/materializar.ts`). Ficha mesclada ou
 *     anonimizada não conta.
 *   - **Marcações `enr:*`:** só pela função do banco `fn_enriquecimento_marcar`, que
 *     mexe só nelas e só grava quando muda.
 *   - **Telefone na ficha:** se o principal não tem telefone, recebe o melhor número
 *     de origem Maps ou site (WhatsApp do site › celular do Maps › celular do site),
 *     com a marcação `enr:fone-empresa`. Os demais números de Maps e site entram em
 *     `contact_phones` com o rótulo da origem. Número de outra ficha (23505 das
 *     travas "um número, uma ficha") é pulado sem erro. **O telefone da Receita
 *     nunca vem para cá**: o chamador nem o passa, e esta função recusa a origem.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Achado } from "@/lib/crm-b2b/contatos-extras";
import { normalizarValor, tipoDoTelefone } from "@/lib/crm-b2b/contatos-extras";
import { logger } from "@/lib/logger";

type SB = SupabaseClient;

export const MARCAS_DO_ENRIQUECIMENTO = {
  cnpjAtivo: "enr:cnpj-ativo",
  cnpjInativo: "enr:cnpj-inativo",
  comSite: "enr:com-site",
  noMaps: "enr:no-maps",
  comWhatsapp: "enr:com-whatsapp",
  foneEmpresa: "enr:fone-empresa",
} as const;

export interface ContatoPrincipal {
  id: string;
  phone_number: string | null;
  email: string | null;
}

const COLUNAS = "id, phone_number, email";

async function fichaPor(db: SB, org: string, coluna: "person_id" | "company_id", valor: string): Promise<ContatoPrincipal | null> {
  const { data } = await db
    .from("contacts")
    .select(COLUNAS)
    .eq("organization_id", org)
    .eq(coluna, valor)
    .is("is_merged_into", null)
    .eq("is_anonymized", false)
    .order("created_at", { ascending: true })
    .limit(1);
  return ((data ?? []) as ContatoPrincipal[])[0] ?? null;
}

export async function contatoPrincipalDaEmpresa(db: SB, org: string, empresaId: string): Promise<ContatoPrincipal | null> {
  const { data: pessoas } = await db
    .from("company_people")
    .select("person_id")
    .eq("organization_id", org)
    .eq("company_id", empresaId)
    .eq("is_primary", true)
    .limit(1);
  const pessoa = ((pessoas ?? []) as { person_id: string | null }[])[0]?.person_id;
  if (pessoa) {
    const f = await fichaPor(db, org, "person_id", pessoa);
    if (f) return f;
  }
  return fichaPor(db, org, "company_id", empresaId);
}

/** Acrescenta e tira marcações `enr:*` da ficha. Devolve `true` quando gravou. Nunca lança. */
export async function marcarFicha(
  db: SB,
  org: string,
  contatoId: string,
  adicionar: readonly string[],
  remover: readonly string[] = [],
): Promise<boolean> {
  const { data, error } = await db.rpc("fn_enriquecimento_marcar", {
    p_org: org,
    p_contato: contatoId,
    p_adicionar: [...adicionar],
    p_remover: [...remover],
  });
  if (error) {
    logger.warn("enriquecimento: marcação recusada", { organization_id: org, contact_id: contatoId, codigo: error.code });
    return false;
  }
  return data === true;
}

const ROTULO: Record<string, string> = {
  "whatsapp|site": "WhatsApp do site",
  "celular|site": "Celular do site",
  "fixo|site": "Fixo do site",
  "whatsapp|maps": "WhatsApp do Maps",
  "celular|maps": "Celular do Maps",
  "fixo|maps": "Fixo do Maps",
};

/** A ordem de preferência para o telefone principal da ficha (D11.4). */
const PREFERENCIA: ReadonlyArray<{ tipo: Achado["tipo"]; origem: Achado["origem"] }> = [
  { tipo: "whatsapp", origem: "site" },
  { tipo: "celular", origem: "maps" },
  { tipo: "celular", origem: "site" },
];

interface Numero {
  e164: string;
  tipo: "whatsapp" | "celular" | "fixo";
  origem: "maps" | "site";
}

/** Os números de Maps e site, normalizados, sem repetição (a primeira ocorrência vence). */
export function numerosDaFicha(achados: readonly Achado[]): Numero[] {
  const vistos = new Set<string>();
  const saida: Numero[] = [];
  for (const a of achados) {
    if (a.origem === "receita") continue;
    if (a.tipo !== "whatsapp" && a.tipo !== "celular" && a.tipo !== "fixo") continue;
    const e164 = normalizarValor(a.tipo === "whatsapp" ? "celular" : a.tipo, a.valor) ?? normalizarValor("fixo", a.valor);
    if (!e164 || vistos.has(e164)) continue;
    vistos.add(e164);
    saida.push({ e164, tipo: a.tipo, origem: a.origem });
  }
  return saida;
}

/** O número que vira o telefone principal da ficha, em ordem de preferência. */
export function candidatosAoPrincipal(numeros: readonly Numero[]): Numero[] {
  const saida: Numero[] = [];
  for (const p of PREFERENCIA) {
    for (const n of numeros) if (n.tipo === p.tipo && n.origem === p.origem && !saida.includes(n)) saida.push(n);
  }
  return saida;
}

export interface ResultadoDaFicha {
  principal: string | null;
  extras: number;
  pulados: number;
}

/**
 * Põe os números de Maps e site na ficha do contato principal. Só grava o que
 * falta; a condição `phone_number is null` vai na própria escrita, então duas
 * rodadas ao mesmo tempo não trocam um número pelo outro.
 */
export async function colocarTelefonesNaFicha(
  db: SB,
  org: string,
  contato: ContatoPrincipal,
  achados: readonly Achado[],
): Promise<ResultadoDaFicha> {
  const numeros = numerosDaFicha(achados);
  const resultado: ResultadoDaFicha = { principal: null, extras: 0, pulados: 0 };
  if (numeros.length === 0) return resultado;
  const usados = new Set<string>();
  if (contato.phone_number) usados.add(contato.phone_number);

  if (!contato.phone_number) {
    for (const n of candidatosAoPrincipal(numeros)) {
      const { data, error } = await db
        .from("contacts")
        .update({
          phone_number: n.e164,
          phone_type: tipoDoTelefone(n.e164),
          phone_whatsapp: n.tipo === "whatsapp" ? "sim" : "nao_sei",
        })
        .eq("organization_id", org)
        .eq("id", contato.id)
        .is("phone_number", null)
        .select("id");
      if (error) {
        if (error.code === "23505") {
          resultado.pulados += 1;
          usados.add(n.e164);
          continue;
        }
        logger.warn("enriquecimento: telefone na ficha recusado", { organization_id: org, contact_id: contato.id, codigo: error.code });
        break;
      }
      if ((data ?? []).length > 0) {
        resultado.principal = n.e164;
        usados.add(n.e164);
        await marcarFicha(db, org, contato.id, [MARCAS_DO_ENRIQUECIMENTO.foneEmpresa]);
      }
      break;
    }
  }

  const { data: jaNaFicha } = await db
    .from("contact_phones")
    .select("phone_number")
    .eq("organization_id", org)
    .eq("contact_id", contato.id);
  for (const l of (jaNaFicha ?? []) as { phone_number: string }[]) usados.add(l.phone_number);

  for (const n of numeros) {
    if (usados.has(n.e164)) continue;
    usados.add(n.e164);
    const { error } = await db.from("contact_phones").insert({
      organization_id: org,
      contact_id: contato.id,
      phone_number: n.e164,
      tipo: tipoDoTelefone(n.e164) ?? "outro",
      whatsapp: n.tipo === "whatsapp" ? "sim" : "nao_sei",
      rotulo: ROTULO[`${n.tipo}|${n.origem}`] ?? null,
      origem: "enriquecimento",
    });
    if (!error) {
      resultado.extras += 1;
      continue;
    }
    if (error.code === "23505") {
      resultado.pulados += 1;
      continue;
    }
    logger.warn("enriquecimento: telefone extra recusado", { organization_id: org, contact_id: contato.id, codigo: error.code });
  }
  return resultado;
}
