/**
 * MP1 · 234 — "Levar ao funil": fila de 50 por chamada, teto de 300 pelo
 * gasto, os pulos e o aviso das regras ativas.
 *
 * `createLeadHandler` é DUBLADO aqui (grava a linha em `crm_leads` do banco
 * falso, com a etapa recebida): o que se prova é a fila e a escolha. A
 * posição distinta na etapa é do handler de negócios, que tem testes próprios.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/app/api/v1/leads/_handler", () => ({
  createLeadHandler: vi.fn(async (db: { inserir: (t: string, l: Record<string, unknown>) => unknown }, ctx: { organization_id: string }, body: Record<string, unknown>) => {
    const linhas = (db as unknown as { linhas: (t: string) => Record<string, unknown>[] }).linhas("crm_leads");
    const posicao = linhas.filter((l) => l.stage_id === body.stage_id).length + 1;
    return db.inserir("crm_leads", { organization_id: ctx.organization_id, ...body, status: "open", position_in_stage: posicao });
  }),
}));

import { ENVIOS_POR_CHAMADA, TETO_DO_ENVIO } from "@/lib/bling/constantes";
import { enfileirarEnvio, previaDoEnvio, processarFilaDoFunil } from "@/lib/bling/levar-ao-funil";
import { BancoFalsoDoBling } from "@/tests/helpers/banco-falso-do-bling";

const ORG = "00000000-0000-4000-8000-000000000001";
const ADMIN = "00000000-0000-4000-8000-0000000000aa";

function semear(n: number) {
  const banco = new BancoFalsoDoBling();
  banco.inserir("bling_estado", { organization_id: ORG });
  for (let i = 0; i < n; i++) {
    banco.inserir("contacts", {
      organization_id: ORG,
      name: `Comprador ${String(i).padStart(3, "0")}`,
      tags: i % 2 === 0 ? ["mkt", "mkt:vip", "mkt:ate-90d"] : ["mkt", "mkt:vip"],
      custom_fields: { bling_total_gasto: 1000 - i },
    });
  }
  return banco;
}

describe("MP1 · 234 — Levar ao funil", () => {
  it("mkt:vip E mkt:ate-90d: só quem tem as duas, por gasto", async () => {
    const banco = semear(10);
    const p = await previaDoEnvio(banco as never, ORG, { marcacoes: ["mkt:vip", "mkt:ate-90d"], modo: "e" }, 100);
    expect(p.candidatos).toBe(5);
    const gastos = p.entram.map((id) => Number((banco.linhas("contacts", (l) => l.id === id)[0]!.custom_fields as Record<string, number>).bling_total_gasto));
    expect(gastos).toEqual([...gastos].sort((a, b) => b - a));
  });

  it("teto de 300 pelo gasto, fila de 50 por chamada, etapa Selecionado com posições distintas", async () => {
    const banco = semear(700);
    const { previa } = await enfileirarEnvio(banco as never, ORG, ADMIN, { marcacoes: ["mkt:vip"], modo: "e" }, 1000);
    expect(previa.entram).toHaveLength(TETO_DO_ENVIO);
    const primeiro = banco.linhas("contacts", (l) => l.id === previa.entram[0])[0]!;
    expect(primeiro.name).toBe("Comprador 000");

    const r1 = await processarFilaDoFunil(banco as never, ORG);
    expect(r1.criados).toBe(ENVIOS_POR_CHAMADA);
    let total = r1.criados;
    for (let i = 0; i < 10; i++) total += (await processarFilaDoFunil(banco as never, ORG)).criados;
    expect(total).toBe(TETO_DO_ENVIO);

    const selecionado = banco.linhas("crm_stages", (l) => l.slug === "selecionado")[0]!;
    const leads = banco.linhas("crm_leads");
    expect(leads.every((l) => l.stage_id === selecionado.id)).toBe(true);
    expect(new Set(leads.map((l) => l.position_in_stage)).size).toBe(leads.length);
    expect(banco.linhas("bling_envios_ao_funil")[0]).toMatchObject({ estado: "concluido", criados: TETO_DO_ENVIO });
  });

  it("os pulos: já em atendimento, já no funil e quem foi pedido duas vezes", async () => {
    const banco = semear(6);
    const [a, b] = banco.linhas("contacts");
    banco.inserir("crm_leads", { organization_id: ORG, contact_id: a!.id, status: "open", pipeline_id: "outro-funil" });
    const primeiro = await enfileirarEnvio(banco as never, ORG, ADMIN, { marcacoes: ["mkt:vip"], modo: "e" }, 1);
    expect(primeiro.previa.pulados.ja_em_atendimento).toBe(1);
    expect(primeiro.previa.entram).toEqual([b!.id]);
    await processarFilaDoFunil(banco as never, ORG);

    const segundo = await previaDoEnvio(banco as never, ORG, { marcacoes: ["mkt:vip"], modo: "e" }, 10);
    expect(segundo.pulados).toMatchObject({ ja_em_atendimento: 1, ja_no_funil: 1 });
    expect(segundo.entram).not.toContain(b!.id);
  });

  it("avisa das regras ativas que valem para o funil", async () => {
    const banco = semear(2);
    banco.inserir("automation_rules", { organization_id: ORG, is_active: true, trigger_config: {} });
    banco.inserir("automation_rules", { organization_id: ORG, is_active: true, trigger_config: { pipeline_id: "outro" } });
    banco.inserir("followup_flow_pointers", { organization_id: ORG, status: "active", trigger_config: null });
    const p = await previaDoEnvio(banco as never, ORG, { marcacoes: ["mkt"], modo: "ou" }, 10);
    expect(p.regras_ativas).toEqual({ automacoes: 1, follow_ups: 1 });
  });
});
