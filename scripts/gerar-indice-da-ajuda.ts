/**
 * `pnpm ajuda:gerar` — regrava os dois arquivos gerados do índice da Ajuda
 * (`lib/ajuda/*.gerado.ts`) a partir de `curso/licoes/*.json` e de `app/app/**`.
 *
 * Rode depois de mudar o curso, criar ou renomear uma tela, ou sincronizar com o
 * autor. O teste `lib/ajuda/indice-gerado.test.ts` fica vermelho até isso.
 */
import fs from "node:fs";
import path from "node:path";

import {
  ARQUIVO_DAS_AULAS_POR_TELA,
  ARQUIVO_DAS_IMPORTACOES,
  gerarArquivosDoIndice,
} from "../lib/ajuda/gerar-indice";

const raiz = path.resolve(__dirname, "..");
const { importacoes, aulasPorTela } = gerarArquivosDoIndice(raiz);
fs.writeFileSync(path.join(raiz, ARQUIVO_DAS_IMPORTACOES), importacoes);
fs.writeFileSync(path.join(raiz, ARQUIVO_DAS_AULAS_POR_TELA), aulasPorTela);
process.stdout.write(`gravados ${ARQUIVO_DAS_IMPORTACOES} e ${ARQUIVO_DAS_AULAS_POR_TELA}\n`);
