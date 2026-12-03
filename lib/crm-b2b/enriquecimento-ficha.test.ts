/**
 * Critério 248 (MP1, D11.4 e D11.6) — o telefone na ficha e `contatos_extras`.
 *
 *   - o WhatsApp do site vence o celular do Maps;
 *   - o telefone da Receita nunca vai para a ficha;
 *   - os demais números entram em `contact_phones`, com o rótulo da origem;
 *   - um número de outra ficha é pulado (a trava "um número, uma ficha" simulada);
 *   - `contatos_extras` não repete itens e não apaga nada.
 */
import { describe, expect, it } from "vitest";

import { BancoFalso, recusarNumeroDeOutraFicha } from "@/lib/crm-b2b/banco-falso.test-helper";
import type { Achado } from "@/lib/crm-b2b/contatos-extras";
import { juntarContatosExtras, TETO_DE_CONTATOS_EXTRAS } from "@/lib/crm-b2b/contatos-extras";
import { colocarTelefonesNaFicha, contatoPrincipalDaEmpresa } from "@/lib/crm-b2b/enriquecimento-ficha";

const ORG = "00000000-0000-4000-8000-0000000000d1";
const AGORA = new Date("2026-12-03T15:00:00.000Z");
const EMPRESA = "00000000-0000-4000-8000-0000000000e1";

function ficha(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: crypto.randomUUID(),
    organization_id: ORG,
    company_id: EMPRESA,
    person_id: null,
    phone_number: null,
    email: null,
    tags: [],
    is_merged_into: null,
    is_anonymized: false,
    created_at: "2026-12-01T10:00:00.000Z",
    ...over,
  };
}

function banco(contatos: Record<string, unknown>[], telefones: Record<string, unknown>[] = []) {
  return new BancoFalso({
    agora: () => AGORA,
    linhas: { contacts: contatos, contact_phones: telefones, company_people: [] },
    recusar: recusarNumeroDeOutraFicha,
  });
}

async function colocar(db: BancoFalso, achados: Achado[]) {
  const principal = await contatoPrincipalDaEmpresa(db.cliente, ORG, EMPRESA);
  expect(principal).not.toBeNull();
  return colocarTelefonesNaFicha(db.cliente, ORG, principal!, achados);
}

const RECEITA_CELULAR: Achado = { tipo: "celular", valor: "+5511900001111", origem: "receita" };
const MAPS_CELULAR: Achado = { tipo: "celular", valor: "+5511944445555", origem: "maps" };
const MAPS_FIXO: Achado = { tipo: "fixo", valor: "+551133334444", origem: "maps" };
const SITE_WHATS: Achado = { tipo: "whatsapp", valor: "+5511987654321", origem: "site" };
const SITE_CELULAR: Achado = { tipo: "celular", valor: "+5511977776666", origem: "site" };
const SITE_FIXO: Achado = { tipo: "fixo", valor: "+551122223333", origem: "site" };

describe("telefone na ficha (critério 248)", () => {
  it("o WhatsApp do site vence o celular do Maps, mesmo achado depois", async () => {
    const db = banco([ficha()]);
    const r = await colocar(db, [MAPS_CELULAR, SITE_CELULAR, SITE_WHATS]);
    const c = db.tabela("contacts")[0]!;
    expect(r.principal).toBe("+5511987654321");
    expect(c.phone_number).toBe("+5511987654321");
    expect(c.phone_whatsapp).toBe("sim");
    expect(c.tags).toContain("enr:fone-empresa");
  });

  it("sem WhatsApp do site: o celular do Maps vence o celular do site", async () => {
    const db = banco([ficha()]);
    await colocar(db, [SITE_CELULAR, MAPS_CELULAR]);
    expect(db.tabela("contacts")[0]!.phone_number).toBe("+5511944445555");
  });

  it("o telefone da Receita nunca vai para a ficha — nem como principal, nem em contact_phones", async () => {
    const db = banco([ficha()]);
    const r = await colocar(db, [RECEITA_CELULAR, { tipo: "fixo", valor: "+551155556666", origem: "receita" }]);
    expect(r).toEqual({ principal: null, extras: 0, pulados: 0 });
    expect(db.tabela("contacts")[0]!.phone_number).toBeNull();
    expect(db.tabela("contact_phones")).toEqual([]);
  });

  it("fixo nunca vira o principal; os demais entram em contact_phones com o rótulo da origem", async () => {
    const db = banco([ficha()]);
    await colocar(db, [MAPS_FIXO, SITE_FIXO, SITE_WHATS, MAPS_CELULAR, RECEITA_CELULAR]);
    expect(db.tabela("contacts")[0]!.phone_number).toBe("+5511987654321");
    const extras = db.tabela("contact_phones").map((p) => `${p.phone_number}|${p.rotulo}|${p.origem}|${p.tipo}`);
    expect(extras.sort()).toEqual(
      [
        "+551122223333|Fixo do site|enriquecimento|fixo",
        "+551133334444|Fixo do Maps|enriquecimento|fixo",
        "+5511944445555|Celular do Maps|enriquecimento|celular",
      ].sort(),
    );
  });

  it("só fixo: a ficha fica sem principal e o fixo vai para contact_phones", async () => {
    const db = banco([ficha()]);
    const r = await colocar(db, [MAPS_FIXO]);
    expect(r.principal).toBeNull();
    expect(db.tabela("contacts")[0]!.phone_number).toBeNull();
    expect(db.tabela("contact_phones").map((p) => p.phone_number)).toEqual(["+551133334444"]);
  });

  it("número de outra ficha é pulado sem erro: o principal passa ao próximo candidato", async () => {
    const outra = ficha({ company_id: null, phone_number: "+5511987654321", created_at: "2026-11-01T00:00:00.000Z" });
    const db = banco([ficha(), outra], [
      { id: crypto.randomUUID(), organization_id: ORG, contact_id: outra.id, phone_number: "+551133334444" },
    ]);
    const r = await colocar(db, [SITE_WHATS, MAPS_CELULAR, MAPS_FIXO]);
    const minha = db.tabela("contacts").find((c) => c.company_id === EMPRESA)!;
    expect(minha.phone_number).toBe("+5511944445555");
    expect(r.pulados).toBe(2); // o WhatsApp (principal de outra) e o fixo (extra de outra)
    expect(db.tabela("contact_phones").filter((p) => p.contact_id === minha.id)).toEqual([]);
    expect(db.tabela("contacts").find((c) => c.id === outra.id)!.phone_number).toBe("+5511987654321");
  });

  it("ficha com telefone: o principal não muda; o resto vai para contact_phones sem repetir o que já está lá", async () => {
    const c = ficha({ phone_number: "+5511900009999" });
    const db = banco([c], [
      { id: crypto.randomUUID(), organization_id: ORG, contact_id: c.id, phone_number: "+5511944445555", rotulo: "manual" },
    ]);
    const r = await colocar(db, [SITE_WHATS, MAPS_CELULAR]);
    expect(r.principal).toBeNull();
    expect(db.tabela("contacts")[0]!.phone_number).toBe("+5511900009999");
    expect(db.tabela("contacts")[0]!.tags).not.toContain("enr:fone-empresa");
    expect(db.tabela("contact_phones").map((p) => `${p.phone_number}|${p.rotulo}`).sort()).toEqual(
      ["+5511944445555|manual", "+5511987654321|WhatsApp do site"].sort(),
    );
  });

  it("rodar de novo não duplica nada", async () => {
    const db = banco([ficha()]);
    await colocar(db, [SITE_WHATS, MAPS_CELULAR, MAPS_FIXO]);
    const antes = db.tabela("contact_phones").length;
    const r = await colocar(db, [SITE_WHATS, MAPS_CELULAR, MAPS_FIXO]);
    expect(r).toEqual({ principal: null, extras: 0, pulados: 0 });
    expect(db.tabela("contact_phones")).toHaveLength(antes);
  });
});

describe("contatos_extras (critério 248, D11.6)", () => {
  const T0 = new Date("2026-12-01T00:00:00.000Z");

  it("não repete por (tipo, valor), normaliza, e o mesmo número em outra grafia é o mesmo item", () => {
    const a = juntarContatosExtras([], [
      { tipo: "celular", valor: "(11) 94444-5555", origem: "maps" },
      { tipo: "celular", valor: "+55 11 94444-5555", origem: "site" },
      { tipo: "email", valor: "Contato@Padaria.com.BR", origem: "site" },
      { tipo: "email", valor: "contato@padaria.com.br", origem: "receita" },
    ], T0);
    expect(a.lista).toEqual([
      { tipo: "celular", valor: "+5511944445555", origem: "maps", encontrado_em: T0.toISOString() },
      { tipo: "email", valor: "contato@padaria.com.br", origem: "site", encontrado_em: T0.toISOString() },
    ]);
    const b = juntarContatosExtras(a.lista, [{ tipo: "celular", valor: "11944445555", origem: "site" }], AGORA);
    expect(b.mudou).toBe(false);
    expect(b.lista).toEqual(a.lista);
  });

  it("nada é apagado: item antigo (até fora da forma) fica, e a origem e a data originais não mudam", () => {
    const atual = [
      { tipo: "fixo", valor: "+551133334444", origem: "receita", encontrado_em: "2026-01-01T00:00:00.000Z" },
      { coisa: "fora da forma, de uma versão futura" },
    ];
    const r = juntarContatosExtras(atual, [
      { tipo: "fixo", valor: "1133334444", origem: "maps" },
      { tipo: "whatsapp", valor: "5511987654321", origem: "site" },
    ], AGORA);
    expect(r.lista.slice(0, 2)).toEqual(atual);
    expect(r.novos).toEqual([{ tipo: "whatsapp", valor: "+5511987654321", origem: "site", encontrado_em: AGORA.toISOString() }]);
  });

  it("até 30 itens: no teto, o achado novo fica de fora e o que está lá fica", () => {
    const cheia = Array.from({ length: TETO_DE_CONTATOS_EXTRAS }, (_, i) => ({
      tipo: "email",
      valor: `pessoa${i}@padaria.com.br`,
      origem: "site",
      encontrado_em: T0.toISOString(),
    }));
    const r = juntarContatosExtras(cheia, [{ tipo: "email", valor: "novo@padaria.com.br", origem: "site" }], AGORA);
    expect(r.mudou).toBe(false);
    expect(r.lista).toEqual(cheia);
  });

  it("valor que não serve ao tipo é descartado (celular que é fixo, e-mail sem domínio)", () => {
    const r = juntarContatosExtras([], [
      { tipo: "celular", valor: "1133334444", origem: "site" },
      { tipo: "email", valor: "contato@", origem: "site" },
    ], AGORA);
    expect(r.lista).toEqual([]);
  });
});
