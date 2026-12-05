import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * O TEXTO DAS AULAS NÃO VAI PARA O NAVEGADOR (spec F6, aceite 6).
 *
 * O botão "Aprenda aqui" roda no navegador em 65 telas. Se ele importar — mesmo
 * de longe — o índice do curso, o JSON das 65 lições entra no bundle de TODAS
 * as telas: centenas de KB que a pessoa baixa sem abrir o painel. Por isso o
 * mapa do botão (`aulas-por-tela.gerado.ts`) é um arquivo à parte, sem import,
 * e o texto chega pela rota `GET /api/v1/ajuda/licoes`.
 *
 * Esta cerca segue os imports DE VALOR a partir do componente cliente, pelo
 * grafo inteiro, e reprova quando algum caminho chega ao curso. Import só de
 * tipo (`import type`) some na compilação e não conta.
 *
 * O que ela NÃO prova: o build em si. A medição no `.next/static` (procurar uma
 * frase única de uma lição nos arquivos do build) está no PR e em
 * `evidence/f6-aprenda-aqui/`, porque um teste de unidade não pode depender de
 * um build que não existe no `test:unit`.
 */

const RAIZ = path.resolve(__dirname, "..", "..");
const ENTRADA = "components/ajuda/AprendaAqui.tsx";
const PROIBIDOS = [
  "lib/ajuda/curso-importacoes.gerado.ts",
  "lib/ajuda/curso.ts",
  "lib/ajuda/aulas.ts",
  "curso/licao.ts",
];

function resolver(de: string, especificador: string): string | null {
  let base: string;
  if (especificador.startsWith("@/")) base = path.join(RAIZ, especificador.slice(2));
  else if (especificador.startsWith("."))
    base = path.resolve(path.dirname(path.join(RAIZ, de)), especificador);
  else return null; // pacote do node_modules
  for (const c of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return path.relative(RAIZ, c);
  }
  return null;
}

/** Imports de VALOR do arquivo (sem `import type` e sem `export type … from`). */
function importsDeValor(arquivo: string): string[] {
  const fonte = fs.readFileSync(path.join(RAIZ, arquivo), "utf8");
  const saida: string[] = [];
  for (const m of fonte.matchAll(
    /^\s*(import|export)\s+(type\s+)?[^;]*?\s+from\s+["']([^"']+)["']/gms,
  )) {
    if (m[2]) continue;
    saida.push(m[3]!);
  }
  for (const m of fonte.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) saida.push(m[1]!);
  for (const m of fonte.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) saida.push(m[1]!);
  return saida;
}

function caminhoAte(proibido: Set<string>): string[] | null {
  const visto = new Set<string>([ENTRADA]);
  const fila: string[][] = [[ENTRADA]];
  while (fila.length) {
    const trilha = fila.shift()!;
    const atual = trilha.at(-1)!;
    if (proibido.has(atual)) return trilha;
    if (atual.endsWith(".json")) continue;
    for (const esp of importsDeValor(atual)) {
      const alvo = esp.endsWith(".json")
        ? path.relative(RAIZ, path.join(RAIZ, esp.replace(/^@\//, "")))
        : resolver(atual, esp);
      if (!alvo || visto.has(alvo)) continue;
      if (alvo.startsWith("curso/licoes/")) return [...trilha, alvo];
      visto.add(alvo);
      fila.push([...trilha, alvo]);
    }
  }
  return null;
}

describe("o texto das aulas fica fora do navegador", () => {
  it("a entrada existe e o grafo anda (controle positivo)", () => {
    expect(fs.existsSync(path.join(RAIZ, ENTRADA))).toBe(true);
    // Se o grafo não andasse, "nenhum caminho" seria verde por acidente.
    expect(caminhoAte(new Set(["lib/ajuda/aulas-por-tela.gerado.ts"]))).not.toBeNull();
  });

  it("nenhum import de valor, direto ou indireto, chega ao curso", () => {
    expect(caminhoAte(new Set(PROIBIDOS))).toBeNull();
  });
});
