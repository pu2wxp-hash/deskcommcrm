/**
 * Cenário comum dos testes do motor do Bling (MP1): banco falso + Bling
 * simulado + uma organização conectada. Nada de credencial real.
 */
import { executarOrganizacao, type ResultadoDaExecucao } from "@/lib/bling/motor";
import { concluirConexao, salvarCredenciais } from "@/lib/bling/conexao";
import type { EnderecosDoBling } from "@/lib/bling/constantes";
import { confirmarImportacao } from "@/lib/bling/tela";
import { BancoFalsoDoBling } from "@/tests/helpers/banco-falso-do-bling";
import { BlingSimulado } from "@/tests/helpers/bling-simulado";

export const ORG = "00000000-0000-4000-8000-000000000001";
export const ADMIN = "00000000-0000-4000-8000-0000000000aa";
const BASE = "http://127.0.0.1:9";
export const ENDERECOS: EnderecosDoBling = {
  api: `${BASE}/Api/v3`,
  autorizacao: `${BASE}/Api/v3/oauth/authorize`,
  token: `${BASE}/Api/v3/oauth/token`,
  revogacao: `${BASE}/oauth/revoke`,
};

/** CPF válido a partir de 9 dígitos. */
export function cpf(base: string): string {
  const d = base.padStart(9, "0").slice(0, 9).split("").map(Number);
  const dv = (n: number[]) => {
    const s = n.reduce((a, x, i) => a + x * (n.length + 1 - i), 0);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  const d1 = dv(d);
  const d2 = dv([...d, d1]);
  return [...d, d1, d2].join("");
}

/** Data `YYYY-MM-DD` de N dias atrás. */
export function diasAtras(n: number, agora = new Date()): string {
  return new Date(agora.getTime() - n * 86_400_000).toISOString().slice(0, 10);
}

export interface Cenario {
  banco: BancoFalsoDoBling;
  sim: BlingSimulado;
  empresasLigadas: boolean;
  deps: () => Parameters<typeof executarOrganizacao>[0];
  rodar: (vezes?: number) => Promise<ResultadoDaExecucao[]>;
  rodarAte: (pred: (fase: string) => boolean, max?: number) => Promise<ResultadoDaExecucao[]>;
  estado: () => Record<string, unknown>;
  importar: () => Promise<void>;
}

export const LOJA_ML = 201;
export const LOJA_SHOPEE = 202;
export const LOJA_PROPRIA = 203;

export async function montarCenario(): Promise<Cenario> {
  const banco = new BancoFalsoDoBling();
  // O relógio do simulado anda 5 s atrás: uma alteração feita no teste cai
  // DENTRO da janela do incremental, que o motor fecha no segundo cheio de agora.
  const sim = new BlingSimulado({ agora: () => new Date(Date.now() - 5000) });
  sim.canais = [
    { id: LOJA_ML, descricao: "Mercado Livre", tipo: "MercadoLivre", situacao: 1 },
    { id: LOJA_SHOPEE, descricao: "Shopee", tipo: "Shopee", situacao: 1 },
    { id: LOJA_PROPRIA, descricao: "Minha loja", tipo: "LojaVirtual", situacao: 1 },
  ];
  banco.inserir("organizations", { id: ORG, name: "Org de teste", settings: {} });
  banco.inserir("user_organizations", { organization_id: ORG, user_id: ADMIN, role: "admin", accepted_at: new Date().toISOString() });
  const c: Cenario = {
    banco,
    sim,
    empresasLigadas: false,
    deps: () => ({
      db: banco as never,
      fetch: sim.fetch as typeof fetch,
      enderecos: ENDERECOS,
      dormir: async () => {},
      aleatorio: () => 0,
      materializacao: { empresasLigadas: async () => c.empresasLigadas },
    }),
    async rodar(vezes = 1) {
      const out: ResultadoDaExecucao[] = [];
      for (let i = 0; i < vezes; i++) out.push(await executarOrganizacao(c.deps(), ORG, new Date(Date.now() + 60_000)));
      return out;
    },
    async rodarAte(pred, max = 60) {
      const out: ResultadoDaExecucao[] = [];
      for (let i = 0; i < max; i++) {
        if (pred(String(c.estado().fase))) return out;
        const r = (await c.rodar())[0]!;
        out.push(r);
        if (r.erro) throw new Error(`execução ${r.fase} falhou: ${r.erro}`);
      }
      throw new Error(`não chegou à fase esperada; está em ${String(c.estado().fase)}`);
    },
    estado: () => banco.linhas("bling_estado", (l) => l.organization_id === ORG)[0] ?? {},
    async importar() {
      if (!(await confirmarImportacao(banco as never, ORG, ADMIN))) throw new Error("importação recusada");
    },
  };
  await salvarCredenciais(banco as never, ORG, sim.clientId, sim.clientSecret);
  await concluirConexao(c.deps(), { orgId: ORG, userId: ADMIN, code: sim.emitirCodigo() });
  return c;
}
