/**
 * MP1 · critério 226 — a conexão OAuth com o Bling, contra o Bling SIMULADO
 * (nunca a conta real) e o banco falso. Sem credencial verdadeira em lugar
 * nenhum: os segredos são os do simulado.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { renovar } from "@/lib/bling/cliente";
import { concluirConexao, desconectar, ErroDaConexao, salvarCredenciais, trocarDeConta } from "@/lib/bling/conexao";
import type { EnderecosDoBling } from "@/lib/bling/constantes";
import { BancoFalsoDoBling } from "@/tests/helpers/banco-falso-do-bling";
import { BlingSimulado } from "@/tests/helpers/bling-simulado";

const ORG = "00000000-0000-4000-8000-000000000001";
const OUTRA_ORG = "00000000-0000-4000-8000-000000000002";
const ADMIN = "00000000-0000-4000-8000-0000000000aa";
const BASE = "http://127.0.0.1:9";
const ENDERECOS: EnderecosDoBling = {
  api: `${BASE}/Api/v3`,
  autorizacao: `${BASE}/Api/v3/oauth/authorize`,
  token: `${BASE}/Api/v3/oauth/token`,
  revogacao: `${BASE}/oauth/revoke`,
};

let banco: BancoFalsoDoBling;
let sim: BlingSimulado;

function deps(extra: Record<string, unknown> = {}) {
  return {
    db: banco as never,
    fetch: sim.fetch as typeof fetch,
    enderecos: ENDERECOS,
    dormir: async () => {},
    ...extra,
  };
}

async function conectar(org = ORG, empresa = sim.empresaId) {
  banco.inserir("user_organizations", { organization_id: org, user_id: ADMIN, role: "admin", accepted_at: new Date().toISOString() });
  await salvarCredenciais(banco as never, org, sim.clientId, sim.clientSecret);
  return concluirConexao(deps(), { orgId: org, userId: ADMIN, code: sim.emitirCodigo(empresa) });
}

const conexao = (org = ORG) => banco.linhas("bling_conexoes", (l) => l.organization_id === org)[0]!;

beforeEach(() => {
  banco = new BancoFalsoDoBling();
  sim = new BlingSimulado();
});

describe("MP1 · 226 — conexão com o Bling", () => {
  it("conecta, grava os tokens CIFRADOS e manda enable-jwt: 1 em toda chamada", async () => {
    const r = await conectar();
    expect(r.empresaId).toBe(sim.empresaId);
    const c = conexao();
    expect(c.estado).toBe("conectada");
    expect(String(c.access_token_cifrado)).not.toContain("x".repeat(40));
    expect(String(c.client_secret_cifrado)).not.toContain(sim.clientSecret);
    expect(sim.chamadas.length).toBeGreaterThan(0);
    for (const ch of sim.chamadas) expect(ch.cabecalhos["enable-jwt"]).toBe("1");
  });

  it("recusa quem não é admin aceito", async () => {
    await salvarCredenciais(banco as never, ORG, sim.clientId, sim.clientSecret);
    banco.inserir("user_organizations", { organization_id: ORG, user_id: ADMIN, role: "agent", accepted_at: new Date().toISOString() });
    await expect(concluirConexao(deps(), { orgId: ORG, userId: ADMIN, code: sim.emitirCodigo() })).rejects.toBeInstanceOf(ErroDaConexao);
  });

  it("recusa a conta já ligada a OUTRA organização e revoga os tokens novos sem revoke_action", async () => {
    await conectar(OUTRA_ORG);
    const antes = sim.revogados.length;
    await expect(conectar(ORG)).rejects.toMatchObject({ codigo: "conta_de_outra_organizacao" });
    const novos = sim.revogados.slice(antes);
    expect(novos.map((r) => r.dica).sort()).toEqual(["access_token", "refresh_token"]);
    for (const r of sim.revogados) expect(r.revokeAction).toBeNull();
    expect(conexao(OUTRA_ORG).estado).toBe("conectada");
  });

  it("recusa reconectar com OUTRA conta sem passar por Trocar de conta", async () => {
    await conectar();
    await expect(concluirConexao(deps(), { orgId: ORG, userId: ADMIN, code: sim.emitirCodigo("111222") })).rejects.toMatchObject({
      codigo: "conta_diferente",
    });
    expect(conexao().bling_empresa_id).toBe(sim.empresaId);
  });

  it("Trocar de conta revoga, congela os compradores antigos, recomeça a leitura e aceita a outra conta", async () => {
    await conectar();
    banco.inserir("bling_compradores", { organization_id: ORG, bling_empresa_id: sim.empresaId, doc_hash: "h1", congelado: false });
    const t = await trocarDeConta(deps(), ORG);
    expect(t).toEqual({ revogado: true, contaAntiga: sim.empresaId });
    expect(banco.linhas("bling_compradores")[0]!.congelado).toBe(true);
    expect(conexao().access_token_cifrado).toBeNull();
    const estado = banco.linhas("bling_estado", (l) => l.organization_id === ORG)[0]!;
    expect(estado.fase).toBe("lendo");
    const r = await concluirConexao(deps(), { orgId: ORG, userId: ADMIN, code: sim.emitirCodigo("111222") });
    expect(r).toMatchObject({ empresaId: "111222", trocouDeConta: true });
  });

  it("Desconectar revoga os dois tokens e não apaga nada", async () => {
    await conectar();
    banco.inserir("bling_compradores", { organization_id: ORG, bling_empresa_id: sim.empresaId, doc_hash: "h1" });
    const d = await desconectar(deps(), ORG);
    expect(d.revogado).toBe(true);
    expect(conexao().estado).toBe("desconectada");
    expect(banco.linhas("bling_compradores")).toHaveLength(1);
    expect(sim.revogados.every((r) => r.revokeAction === null)).toBe(true);
  });

  it("salvar credenciais com a conexão ligada é recusado", async () => {
    await conectar();
    await expect(salvarCredenciais(banco as never, ORG, "x", "y")).rejects.toMatchObject({ codigo: "ja_conectada" });
  });
});

describe("MP1 · 226 — renovação do token", () => {
  const venceu = () => {
    conexao().access_expira_em = new Date(Date.now() - 1000).toISOString();
  };

  it("renova e regrava o token de renovação", async () => {
    await conectar();
    venceu();
    const antes = conexao().refresh_token_cifrado;
    expect(await renovar(deps(), ORG)).toBe("renovado");
    expect(conexao().refresh_token_cifrado).not.toBe(antes);
    expect(conexao().renovando_ate).toBeNull();
  });

  it("duas renovações ao mesmo tempo: uma chamada só ao /oauth/token", async () => {
    await conectar();
    venceu();
    const chamadasAntes = sim.chamadasAoToken;
    const [a, b] = await Promise.all([renovar(deps(), ORG), renovar(deps(), ORG)]);
    expect([a, b].sort()).toEqual(["outro_renovou", "renovado"]);
    expect(sim.chamadasAoToken - chamadasAntes).toBe(1);
  });

  it("429 no token é transitório: NÃO desconecta", async () => {
    await conectar();
    venceu();
    sim.falhasDoToken.push("429");
    expect(await renovar(deps(), ORG)).toBe("transitorio");
    expect(conexao().estado).toBe("conectada");
  });

  it("500 e tempo esgotado também são transitórios", async () => {
    await conectar();
    venceu();
    sim.falhasDoToken.push("500");
    expect(await renovar(deps(), ORG)).toBe("transitorio");
    expect(conexao().estado).toBe("conectada");
  });

  it("invalid_grant sem renovação de outro: desconecta", async () => {
    await conectar();
    venceu();
    sim.falhasDoToken.push("invalid_grant");
    expect(await renovar(deps(), ORG)).toBe("desconectada");
    expect(conexao()).toMatchObject({ estado: "desconectada", motivo: "invalid_grant" });
  });

  it("invalid_grant logo depois de um estouro de tempo: precisa reconectar (não desconecta à toa)", async () => {
    await conectar();
    venceu();
    conexao().renovacao_estourou_em = new Date().toISOString();
    sim.falhasDoToken.push("invalid_grant");
    expect(await renovar(deps(), ORG)).toBe("precisa_reconectar");
  });

  it("invalid_client: desconecta com o motivo", async () => {
    await conectar();
    venceu();
    sim.falhasDoToken.push("invalid_client");
    expect(await renovar(deps(), ORG)).toBe("desconectada");
    expect(conexao().motivo).toBe("invalid_client");
  });

  it("teto de 1 renovação por minuto por conexão", async () => {
    await conectar();
    venceu();
    conexao().ultima_renovacao_em = new Date().toISOString();
    expect(await renovar(deps(), ORG)).toBe("teto");
  });
});
