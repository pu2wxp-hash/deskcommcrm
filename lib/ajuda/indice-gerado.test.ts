/**
 * Os arquivos gerados do índice da Ajuda batem com o disco (spec F6, aceite 6).
 *
 * Vermelho aqui depois de uma sincronização com o autor é o ESPERADO: o curso
 * ou as telas mudaram. Conserto: `pnpm ajuda:gerar` e commitar os dois arquivos.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  ARQUIVO_DAS_AULAS_POR_TELA,
  ARQUIVO_DAS_IMPORTACOES,
  gerarArquivosDoIndice,
} from "./gerar-indice";

const raiz = path.resolve(__dirname, "..", "..");

describe("arquivos gerados do índice da Ajuda", () => {
  it("estão em dia com curso/licoes e app/app (rode `pnpm ajuda:gerar` se não)", () => {
    const { importacoes, aulasPorTela } = gerarArquivosDoIndice(raiz);
    expect(fs.readFileSync(path.join(raiz, ARQUIVO_DAS_IMPORTACOES), "utf8")).toBe(importacoes);
    expect(fs.readFileSync(path.join(raiz, ARQUIVO_DAS_AULAS_POR_TELA), "utf8")).toBe(aulasPorTela);
  });

  it("reprova quando o diretório do curso muda sem regerar", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ajuda-indice-"));
    try {
      fs.cpSync(path.join(raiz, "curso", "licoes"), path.join(tmp, "curso", "licoes"), {
        recursive: true,
      });
      fs.mkdirSync(path.join(tmp, "app", "app", "nova"), { recursive: true });
      fs.writeFileSync(path.join(tmp, "app", "app", "nova", "page.tsx"), "");
      fs.writeFileSync(
        path.join(tmp, "curso", "licoes", "zz-modulo-novo.json"),
        JSON.stringify({ id: "zz", titulo: "Nova", tela: "/app/nova", resumo: "r", licoes: [{}] }),
      );
      const { importacoes, aulasPorTela } = gerarArquivosDoIndice(tmp);
      expect(importacoes).toContain("import m");
      expect(importacoes).toContain("zz-modulo-novo.json");
      expect(aulasPorTela).toContain('"/app/nova": 1');
      expect(fs.readFileSync(path.join(raiz, ARQUIVO_DAS_IMPORTACOES), "utf8")).not.toBe(
        importacoes,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("o mapa do navegador não importa nada (o texto do curso não vai para o pacote)", () => {
    const mapa = fs.readFileSync(path.join(raiz, ARQUIVO_DAS_AULAS_POR_TELA), "utf8");
    expect(mapa).not.toMatch(/^\s*import\b/m);
    expect(mapa).not.toMatch(/require\(/);
  });
});
