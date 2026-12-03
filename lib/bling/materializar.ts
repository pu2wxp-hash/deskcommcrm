/**
 * Materialização (MP1 D4 e D8.4): comprador → ficha (e empresa), sem reler o
 * Bling. Grava DIRETO no banco, sem eventos `contact.*` (D9): nada de
 * negócio, conversa, mensagem, follow-up, agente nem automação.
 *
 * Como achar a ficha (D4), nesta ordem:
 *   1. o `contact_id` já ligado, seguindo `is_merged_into`;
 *   2. PF: `cpf_hash` entre fichas não mescladas;
 *   3. PJ: a empresa do `normalized_cnpj` e, dentro dela, o contato principal
 *      (`company_people.is_primary` → `contacts.person_id`; senão o mais antigo
 *      com `company_id`; senão ficha nova ligada por `company_id`);
 *   4. telefone, se a ficha achada não tem `cpf_hash` (ou tem o mesmo) e não tem
 *      `company_id` (ou tem o da mesma empresa); para PF, só ficha sem empresa;
 *   5. e-mail real, com a mesma condição;
 *   6. ficha nova, `source = 'bling'`.
 *
 * Ficha existente: nada preenchido é sobrescrito. Telefone ou e-mail de outra
 * ficha que a condição recusa é DESCARTADO e conta como conflito. O CPF chega a
 * `contacts.cpf_encrypted` COPIADO do comprador — o cron nunca decifra.
 */
import { ehMarketplace, pedidoConta } from "./classificar";
import { COLUNAS_DO_COMPRADOR, COLUNAS_DO_PEDIDO, type DadosDoComprador, type LinhaDePedido, type LinhaDoComprador } from "./contatos";
import { configDaClassificacao, cursor, gravarComGeracao, gravarCursor, somar, type ContextoDaFase } from "./estado";
import { garantirFunil } from "./funil";
import { recalcularFichas } from "./recalculo";

const LOTE = 100;

interface FichaExistente {
  id: string;
  name: string | null;
  phone_number: string | null;
  email: string | null;
  cpf_hash: string | null;
  company_id: string | null;
  zip_code: string | null;
  street: string | null;
  number: string | null;
  complement: string | null;
  district: string | null;
  city: string | null;
  state: string | null;
  is_merged_into: string | null;
  is_anonymized: boolean;
}

const COLUNAS_DA_FICHA =
  "id, name, phone_number, email, cpf_hash, company_id, zip_code, street, number, complement, district, city, state, is_merged_into, is_anonymized";

export interface DepsDaMaterializacao {
  /** O módulo de empresas (`crm_b2b`) está ligado nesta organização? */
  empresasLigadas: (orgId: string) => Promise<boolean>;
}

/** Os dados do contato do Bling mais recente do comprador (o que vai para a ficha). */
function dadosPrincipais(c: LinhaDoComprador, pedidos: LinhaDePedido[]) {
  const ordenados = [...pedidos].sort((a, b) => (a.data === b.data ? Number(b.id) - Number(a.id) : a.data < b.data ? 1 : -1));
  const por = (c.dados as DadosDoComprador).por_contato ?? {};
  for (const p of ordenados) {
    const d = por[String(p.bling_contato_id)];
    if (d) return d;
  }
  return Object.values(por).find((d) => d) ?? null;
}

async function fichaPor(ctx: ContextoDaFase, coluna: string, valor: string): Promise<FichaExistente | null> {
  const { data } = await ctx.db
    .from("contacts")
    .select(COLUNAS_DA_FICHA)
    .eq("organization_id", ctx.orgId)
    .eq(coluna, valor)
    .is("is_merged_into", null)
    .eq("is_anonymized", false)
    .order("created_at", { ascending: true })
    .limit(1);
  return ((data ?? []) as FichaExistente[])[0] ?? null;
}

async function seguirMescla(ctx: ContextoDaFase, id: string): Promise<FichaExistente | null> {
  let atual: string | null = id;
  for (let i = 0; i < 6 && atual; i++) {
    const { data } = await ctx.db.from("contacts").select(COLUNAS_DA_FICHA).eq("organization_id", ctx.orgId).eq("id", atual).maybeSingle();
    const f = data as FichaExistente | null;
    if (!f) return null;
    if (!f.is_merged_into) return f.is_anonymized ? null : f;
    atual = f.is_merged_into;
  }
  return null;
}

/** A empresa do CNPJ (cria se o módulo está ligado). */
export async function garantirEmpresa(ctx: ContextoDaFase, cnpj: string, nome: string | null): Promise<string | null> {
  const achar = async () => {
    const { data } = await ctx.db.from("companies").select("id").eq("organization_id", ctx.orgId).eq("normalized_cnpj", cnpj).maybeSingle();
    return (data as { id: string } | null)?.id ?? null;
  };
  const id = await achar();
  if (id) return id;
  const { error } = await ctx.db.from("companies").insert({
    organization_id: ctx.orgId,
    cnpj,
    normalized_cnpj: cnpj,
    legal_name: nome,
  });
  if (error && error.code !== "23505") throw new Error(`companies: ${error.message}`);
  somar(ctx, "empresas_criadas");
  ctx.efeito = true;
  return achar();
}

async function contatoPrincipalDaEmpresa(ctx: ContextoDaFase, empresaId: string): Promise<FichaExistente | null> {
  const { data: pessoas } = await ctx.db
    .from("company_people")
    .select("person_id")
    .eq("organization_id", ctx.orgId)
    .eq("company_id", empresaId)
    .eq("is_primary", true)
    .limit(1);
  const pessoa = ((pessoas ?? []) as { person_id: string }[])[0]?.person_id;
  if (pessoa) {
    const f = await fichaPor(ctx, "person_id", pessoa);
    if (f) return f;
  }
  return fichaPor(ctx, "company_id", empresaId);
}

/** A condição dos passos 4 e 5 da D4. */
function aceita(f: FichaExistente, c: LinhaDoComprador, empresaId: string | null): boolean {
  if (f.cpf_hash && f.cpf_hash !== c.cpf_hash) return false;
  if (c.doc_tipo === "cnpj") return !f.company_id || f.company_id === empresaId;
  return !f.company_id;
}

export interface ResultadoDaFicha {
  contactId: string | null;
  companyId: string | null;
  criada: boolean;
  conflitos: number;
}

/** Acha ou cria a ficha de UM comprador. */
export async function materializarComprador(
  ctx: ContextoDaFase,
  deps: DepsDaMaterializacao,
  c: LinhaDoComprador,
  pedidos: LinhaDePedido[],
): Promise<ResultadoDaFicha> {
  const d = dadosPrincipais(c, pedidos);
  const empresasLigadas = c.doc_tipo === "cnpj" && c.cnpj ? await deps.empresasLigadas(ctx.orgId) : false;
  let empresaId: string | null = c.company_id;
  if (empresasLigadas && c.cnpj && !empresaId) empresaId = await garantirEmpresa(ctx, c.cnpj, c.nome ?? d?.nome ?? null);

  let ficha: FichaExistente | null = null;
  if (c.contact_id) ficha = await seguirMescla(ctx, c.contact_id);
  if (!ficha && c.doc_tipo === "cpf" && c.cpf_hash) ficha = await fichaPor(ctx, "cpf_hash", c.cpf_hash);
  if (!ficha && c.doc_tipo === "cnpj" && empresaId) ficha = await contatoPrincipalDaEmpresa(ctx, empresaId);

  let telefone = d?.celular ?? null;
  let email = d?.emailReal ?? null;
  let conflitos = 0;
  if (telefone) {
    const dono = await fichaPor(ctx, "phone_number", telefone);
    if (dono && (!ficha || dono.id !== ficha.id)) {
      if (!ficha && aceita(dono, c, empresaId)) ficha = dono;
      else {
        telefone = null;
        conflitos += 1;
      }
    }
  }
  if (email) {
    const dono = await fichaPor(ctx, "email_normalized", email.toLowerCase());
    if (dono && (!ficha || dono.id !== ficha.id)) {
      if (!ficha && aceita(dono, c, empresaId)) ficha = dono;
      else {
        email = null;
        conflitos += 1;
      }
    }
  }
  if (conflitos > 0) somar(ctx, "conflitos", conflitos);

  const endereco = d?.endereco ?? null;
  const nome = d?.nome ?? c.nome ?? null;

  if (ficha) {
    // Só o vazio é completado (D4).
    const patch: Record<string, unknown> = {};
    if (!ficha.name && nome) patch.name = nome;
    if (!ficha.phone_number && telefone) patch.phone_number = telefone;
    if (!ficha.email && email) patch.email = email;
    if (!ficha.cpf_hash && c.cpf_hash && c.cpf_cifrado) {
      patch.cpf_hash = c.cpf_hash;
      patch.cpf_encrypted = c.cpf_cifrado;
    }
    if (!ficha.company_id && empresaId) patch.company_id = empresaId;
    if (endereco) {
      for (const k of ["zip_code", "street", "number", "complement", "district", "city", "state"] as const) {
        if (!ficha[k] && endereco[k]) patch[k] = endereco[k];
      }
    }
    if (Object.keys(patch).length > 0) await gravarFicha(ctx, () => ctx.db.from("contacts").update(patch).eq("organization_id", ctx.orgId).eq("id", ficha!.id), patch);
    await telefoneFixo(ctx, ficha.id, d?.fixo ?? null, telefone ?? ficha.phone_number);
    somar(ctx, "fichas_reaproveitadas");
    return { contactId: ficha.id, companyId: empresaId, criada: false, conflitos };
  }

  // Ficha nova: antes, o titular não pode ter pedido para ser apagado (D10).
  if (telefone) {
    const { data: apagado } = await ctx.db.rpc("fn_titular_apagado_a_pedido", { p_org: ctx.orgId, p_telefone: telefone, p_lid: null });
    if (apagado === true) {
      somar(ctx, "titulares_apagados_a_pedido");
      return { contactId: null, companyId: empresaId, criada: false, conflitos };
    }
  }
  const linha: Record<string, unknown> = {
    organization_id: ctx.orgId,
    name: nome,
    source: "bling",
    phone_number: telefone,
    email,
    company_id: empresaId,
    ...(c.cpf_hash && c.cpf_cifrado ? { cpf_hash: c.cpf_hash, cpf_encrypted: c.cpf_cifrado } : {}),
    ...(endereco ?? {}),
  };
  const id = await gravarFicha(ctx, () => ctx.db.from("contacts").insert(linha).select("id").single(), linha);
  if (!id) return { contactId: null, companyId: empresaId, criada: false, conflitos };
  await telefoneFixo(ctx, id, d?.fixo ?? null, telefone);
  somar(ctx, "fichas_criadas");
  ctx.efeito = true;
  return { contactId: id, companyId: empresaId, criada: true, conflitos };
}

/**
 * Executa a escrita; em 23505 (telefone, e-mail ou CPF de outra ficha que
 * apareceu entre a leitura e a escrita), descarta o campo e tenta de novo.
 */
async function gravarFicha(
  ctx: ContextoDaFase,
  escrever: () => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>,
  linha: Record<string, unknown>,
): Promise<string | null> {
  for (const campo of [null, "phone_number", "email", "cpf_hash"] as const) {
    if (campo) {
      if (!(campo in linha)) continue;
      delete linha[campo];
      if (campo === "cpf_hash") delete linha.cpf_encrypted;
      somar(ctx, "conflitos");
    }
    const { data, error } = await escrever();
    if (!error) {
      ctx.efeito = true;
      return (data as { id?: string } | null)?.id ?? null;
    }
    if (error.code !== "23505") throw new Error(`contacts: ${error.message}`);
  }
  return null;
}

/** O fixo diferente do celular vai para `contact_phones` (D5), se nenhuma ficha o usa. */
async function telefoneFixo(ctx: ContextoDaFase, contactId: string, fixo: string | null, principal: string | null): Promise<void> {
  if (!fixo || fixo === principal) return;
  const { data: dono } = await ctx.db.from("contacts").select("id").eq("organization_id", ctx.orgId).eq("phone_number", fixo).limit(1);
  if (((dono ?? []) as unknown[]).length > 0) return;
  const { error } = await ctx.db.from("contact_phones").insert({
    organization_id: ctx.orgId,
    contact_id: contactId,
    phone_number: fixo,
    tipo: "fixo",
    whatsapp: "nao_sei",
    origem: "importacao",
  });
  if (error && error.code !== "23505") throw new Error(`contact_phones: ${error.message}`);
  if (!error) {
    somar(ctx, "telefones_extras");
    ctx.efeito = true;
  }
}

/**
 * Materializa os compradores ainda sem ficha (cursor por id). Usado pela fase
 * `materializando` e, no regime, para compradores novos e "Liberar".
 * Devolve `true` quando não sobrou ninguém.
 */
export async function materializarPendentes(ctx: ContextoDaFase, deps: DepsDaMaterializacao, chaveDoCursor: string): Promise<boolean> {
  const cfg = configDaClassificacao(ctx.estado, ctx.hoje);
  let depoisDe = cursor<string>(ctx, chaveDoCursor) ?? "";
  for (;;) {
    if (!ctx.cli.noPrazo()) return false;
    let q = ctx.db
      .from("bling_compradores")
      .select(COLUNAS_DO_COMPRADOR)
      .eq("organization_id", ctx.orgId)
      .eq("ignorado", false)
      .is("materializado_em", null)
      .order("id")
      .limit(LOTE);
    if (depoisDe) q = q.gt("id", depoisDe);
    const { data, error } = await q;
    if (error) throw new Error(`bling_compradores: ${error.message}`);
    const lote = (data ?? []) as LinhaDoComprador[];
    if (lote.length === 0) {
      await gravarCursor(ctx, chaveDoCursor, "");
      return true;
    }
    const { data: ps } = await ctx.db
      .from("bling_pedidos")
      .select(COLUNAS_DO_PEDIDO)
      .eq("organization_id", ctx.orgId)
      .in("comprador_id", lote.map((c) => c.id));
    const porComprador = new Map<string, LinhaDePedido[]>();
    for (const p of (ps ?? []) as LinhaDePedido[]) porComprador.set(p.comprador_id!, [...(porComprador.get(p.comprador_id!) ?? []), p]);
    const tocadas: string[] = [];
    for (const c of lote) {
      const pedidos = porComprador.get(c.id) ?? [];
      // Loja pendente: espera a escolha (D6). Só com compra que conta vira ficha.
      const deLojaDecidida = pedidos.filter((p) => cfg.mapaLojas[String(p.loja_id)] !== "pendente");
      const contam = deLojaDecidida.filter((p) =>
        ehMarketplace(cfg.mapaLojas[String(p.loja_id)]) &&
        pedidoConta({ id: Number(p.id), data: p.data, total: Number(p.total), situacaoId: p.situacao_id, lojaId: Number(p.loja_id), excluido: p.excluido }, cfg),
      );
      if (contam.length === 0) {
        somar(ctx, pedidos.length > deLojaDecidida.length ? "esperando_loja_pendente" : "sem_compra_que_conta");
        continue;
      }
      const r = await materializarComprador(ctx, deps, c, pedidos);
      if (!r.contactId) {
        // Titular que pediu para ser apagado: fica ignorado para sempre.
        await ctx.db
          .from("bling_compradores")
          .update({ ignorado: true, ignorado_para_sempre: true, ignorado_motivo: "anonimizado", ignorado_em: ctx.agora.toISOString() })
          .eq("organization_id", ctx.orgId)
          .eq("id", c.id);
        continue;
      }
      await ctx.db
        .from("bling_compradores")
        .update({ contact_id: r.contactId, company_id: r.companyId, materializado_em: ctx.agora.toISOString(), updated_at: ctx.agora.toISOString() })
        .eq("organization_id", ctx.orgId)
        .eq("id", c.id);
      tocadas.push(r.contactId);
    }
    if (tocadas.length > 0) await recalcularFichas(ctx, tocadas);
    depoisDe = lote[lote.length - 1]!.id;
    await gravarCursor(ctx, chaveDoCursor, depoisDe);
  }
}

/** Uma chamada de `materializando`. `true` = terminou e passou a `completando`. */
export async function faseMaterializando(ctx: ContextoDaFase, deps: DepsDaMaterializacao): Promise<boolean> {
  const funil = await garantirFunil(ctx.db, ctx.orgId);
  ctx.estado.pipeline_id = funil.pipelineId;
  if (funil.criouAlgo) ctx.efeito = true;
  const acabou = await materializarPendentes(ctx, deps, "materializar");
  if (!acabou) return false;
  await gravarComGeracao(ctx, { fase: "completando" });
  return true;
}

/**
 * O VALOR "cnpj" de `doc_tipo`. Constante e não literal: `bling_compradores` tem
 * também uma COLUNA `cnpj`, e o gate `postgrest-nao-compara-coluna-com-coluna`
 * lê `.eq("doc_tipo", "cnpj")` como comparação entre duas colunas.
 */
const DOC_CNPJ = "cnpj";

/** Módulo de empresas ligado depois (D4, 241): o recálculo cria as empresas dos PJ. */
export async function criarEmpresasQueFaltam(ctx: ContextoDaFase, deps: DepsDaMaterializacao): Promise<void> {
  if (!(await deps.empresasLigadas(ctx.orgId))) return;
  const { data } = await ctx.db
    .from("bling_compradores")
    .select(COLUNAS_DO_COMPRADOR)
    .eq("organization_id", ctx.orgId)
    .eq("ignorado", false)
    .eq("doc_tipo", DOC_CNPJ)
    .is("company_id", null)
    .not("contact_id", "is", null)
    .limit(200);
  for (const c of (data ?? []) as LinhaDoComprador[]) {
    if (!c.cnpj) continue;
    const empresa = await garantirEmpresa(ctx, c.cnpj, c.nome);
    if (!empresa) continue;
    await ctx.db.from("bling_compradores").update({ company_id: empresa }).eq("organization_id", ctx.orgId).eq("id", c.id);
    await ctx.db.from("contacts").update({ company_id: empresa }).eq("organization_id", ctx.orgId).eq("id", c.contact_id!).is("company_id", null);
    somar(ctx, "empresas_ligadas_depois");
  }
}
