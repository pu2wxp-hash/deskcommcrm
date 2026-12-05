import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { AULAS_POR_TELA } from "@/lib/ajuda/aulas-por-tela.gerado";

import { RAIZ_DO_REPO } from "./helpers/varrer-codigo";

/**
 * TODA TELA COM AULAS NO CURSO TEM O BOTÃO "APRENDA AQUI" (spec F6, E1).
 *
 * ─── O defeito que esta cerca existe para não repetir ──────────────────────
 *
 * O botão entra no cabeçalho como uma linha, `<AprendaAqui />`, sem props. Uma
 * linha é o que a próxima tela esquece — e o que uma sincronização com o autor
 * apaga sem conflito. A régua parte do mapa GERADO das aulas
 * (`lib/ajuda/aulas-por-tela.gerado.ts`), não de uma lista escrita à mão: o
 * módulo novo do curso entra na conta no dia em que o índice é regerado
 * (`pnpm ajuda:gerar`), e a falha nomeia a rota que ficou sem botão.
 *
 * ─── Onde o botão pode estar ────────────────────────────────────────────────
 *
 * 1. No `page.tsx` da rota, depois da descrição (ou do `<h1>`).
 * 2. No `CabecalhoDaSubTela` — ele põe o botão quando o título é dele.
 * 3. No arquivo que tem o `<h1>` da tela (`_client`, `_components/…`), listado
 *    em `ONDE_MORA` com a corrente de importação desde o `page.tsx`.
 *
 * ─── O que ela NÃO prova ───────────────────────────────────────────────────
 *
 * Não prova que o botão aparece renderizado nem a ordem visual: quem prova é
 * `e2e/aprenda-aqui.spec.ts`, pela tela, em cinco rotas.
 */

const BOTAO = "<AprendaAqui />";

/**
 * Telas cujo `<h1>` mora fora do `page.tsx`. Cada entrada é a corrente de
 * arquivos, do primeiro que o `page.tsx` importa até o que tem o botão: cada
 * elo precisa importar o próximo, senão a entrada é ficção.
 */
const ONDE_MORA: Record<string, readonly string[]> = {
  "/app/settings/atualizacao": ["app/app/settings/atualizacao/_components/UpdatePanel.tsx"],
  "/app/settings/tenant/proposals": ["app/app/settings/tenant/proposals/_client.tsx"],
  "/app/settings/tenant/proposals/modelos": [
    "app/app/settings/tenant/proposals/modelos/_client.tsx",
  ],
  "/app/agenda": ["app/app/agenda/_client.tsx"],
  "/app/campaigns": ["app/app/campaigns/_client.tsx"],
  "/app/calls": ["app/app/calls/_client.tsx"],
  "/app/contacts": ["app/app/contacts/_client.tsx"],
  "/app/companies": ["app/app/companies/_client.tsx"],
  "/app/ai/runs": ["app/app/ai/runs/_components/ExecucoesDeIa.tsx"],
  "/app/extensions": ["components/extensions/ExtensionsManager.tsx"],
  "/app/imports": ["app/app/imports/_client.tsx"],
  "/app/people": ["app/app/people/_client.tsx"],
  "/app/tasks/planos": ["app/app/tasks/planos/_client.tsx"],
  "/app/products": ["app/app/products/_client.tsx"],
  "/app/proposals": ["app/app/proposals/_client.tsx"],
  "/app/prospecting": ["app/app/prospecting/_client.tsx"],
  "/app/ai/providers": ["app/app/ai/providers/_components/PainelDeProvedores.tsx"],
  "/app/tasks": ["app/app/tasks/_components/TarefasClient.tsx"],
  "/app/inbox": ["components/inbox/InboxLayout.tsx"],
};

function ler(relativo: string): string {
  return fs.readFileSync(path.join(RAIZ_DO_REPO, relativo), "utf8");
}

function paginaDaRota(rota: string): string {
  return `app/app${rota.slice("/app".length)}/page.tsx`;
}

/** `import … from "<especificador>"` que aponta para `alvo` (sem extensão). */
function importa(fonte: string, alvo: string): boolean {
  const semExtensao = alvo.replace(/\.tsx?$/, "");
  const nome = path.basename(semExtensao);
  const especificadores = [...fonte.matchAll(/from\s+["']([^"']+)["']/g)].map((m) => m[1]!);
  return especificadores.some(
    (e) => e === `@/${semExtensao}` || (e.startsWith(".") && path.basename(e) === nome),
  );
}

/** `CabecalhoDaSubTela` com `titulo=`: o cabeçalho põe o botão. */
function usaCabecalhoComTitulo(fonte: string): boolean {
  return /<CabecalhoDaSubTela\b[^>]*\btitulo=/.test(fonte);
}

describe("o botão Aprenda aqui cobre as telas do curso", () => {
  const rotas = Object.keys(AULAS_POR_TELA).sort();

  it("o mapa gerado tem as telas (controle positivo)", () => {
    // Zero rota é indistinguível de "está tudo em ordem".
    expect(rotas.length).toBeGreaterThanOrEqual(60);
    expect(rotas).toEqual(
      expect.arrayContaining(["/app/connections", "/app/kanban", "/app/inbox"]),
    );
  });

  it("o CabecalhoDaSubTela põe o botão, e só quando o título é dele", () => {
    const fonte = ler("components/settings/CabecalhoDaSubTela.tsx");
    expect(fonte).toMatch(/\{titulo != null \? <AprendaAqui \/> : null\}/);
  });

  it("toda rota com aulas tem página, e a página chega ao botão", () => {
    const faltando: string[] = [];
    for (const rota of rotas) {
      const pagina = paginaDaRota(rota);
      if (!fs.existsSync(path.join(RAIZ_DO_REPO, pagina))) {
        faltando.push(`${rota}: sem ${pagina}`);
        continue;
      }
      const fonte = ler(pagina);
      if (fonte.includes(BOTAO) || usaCabecalhoComTitulo(fonte)) continue;
      const corrente = ONDE_MORA[rota];
      if (!corrente) {
        faltando.push(`${rota}: ${pagina} não tem ${BOTAO} nem CabecalhoDaSubTela com título`);
        continue;
      }
      let anterior = fonte;
      for (const elo of corrente) {
        if (!importa(anterior, elo)) faltando.push(`${rota}: a corrente não chega a ${elo}`);
        anterior = ler(elo);
      }
      if (!anterior.includes(BOTAO)) faltando.push(`${rota}: ${corrente.at(-1)} sem ${BOTAO}`);
    }
    expect(faltando, faltando.join("\n")).toEqual([]);
  });

  it("ONDE_MORA não guarda rota que saiu do curso nem rota já coberta pelo page.tsx", () => {
    const sobras = Object.keys(ONDE_MORA).filter((rota) => {
      if (!(rota in AULAS_POR_TELA)) return true;
      const fonte = ler(paginaDaRota(rota));
      return fonte.includes(BOTAO) || usaCabecalhoComTitulo(fonte);
    });
    expect(sobras).toEqual([]);
  });

  it("o botão é sempre a linha sem props", () => {
    const comProps = [...new Set([...Object.values(ONDE_MORA).flat(), ...rotas.map(paginaDaRota)])]
      .filter((arquivo) => fs.existsSync(path.join(RAIZ_DO_REPO, arquivo)))
      .filter((arquivo) => /<AprendaAqui\s+[^/]/.test(ler(arquivo)));
    expect(comProps).toEqual([]);
  });
});
