/**
 * O GERADOR do índice da Ajuda (F6, E1) — quem escreve os dois arquivos
 * `*.gerado.ts` desta pasta a partir do disco.
 *
 * ─── Por que gerar, e não ler o disco em produção ──────────────────────────
 *
 * O estágio final do `Dockerfile` copia só `.next/standalone` e `public`: ler
 * `curso/licoes/*.json` do disco funcionaria em `pnpm dev` e quebraria em toda
 * VPS. E o TypeScript não importa JSON por glob. Por isso o índice é um arquivo
 * com uma IMPORTAÇÃO ESTÁTICA por módulo do curso — o bundler leva o JSON para
 * dentro do servidor, e só para dentro do servidor.
 *
 * ─── Por que DOIS arquivos ──────────────────────────────────────────────────
 *
 * O botão "Aprenda aqui" roda no navegador e só precisa do número de aulas de
 * cada tela. Se o mapa morasse no arquivo das importações, o botão puxaria para
 * o pacote do navegador o texto inteiro do curso (~81 mil palavras) — o teste
 * do build procura frase de lição em `.next/static` e reprova isso. O mapa vai
 * num arquivo sem importação nenhuma.
 *
 * ─── Por que as rotas de `app/app/**` entram aqui ──────────────────────────
 *
 * Normalizar a rota de um passo (`/app/companies/f1a0…` → `/app/companies/[id]`)
 * exige saber quais pastas existem. Em produção não há `app/` no disco, então a
 * lista de telas é gerada junto. O teste `lib/ajuda/indice-gerado.test.ts`
 * reprova quando o curso ou as telas mudam sem regerar — é o vermelho esperado
 * depois de uma sincronização com o autor (`pnpm ajuda:gerar` conserta).
 *
 * Só os módulos de telas `/app/*` entram: os de `/admin/*` ficam fora da Ajuda
 * de `/app` nesta versão (spec F6 §2).
 */
import fs from "node:fs";
import path from "node:path";

const CABECALHO =
  "// ARQUIVO GERADO por `pnpm ajuda:gerar` (lib/ajuda/gerar-indice.ts). Não edite à mão:\n" +
  "// o teste lib/ajuda/indice-gerado.test.ts reprova quando ele difere do disco.\n";

interface ModuloLido {
  arquivo: string;
  id: string;
  tela: string;
  aulas: number;
}

function lerModulos(raiz: string): ModuloLido[] {
  const dir = path.join(raiz, "curso", "licoes");
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((arquivo) => {
      const j = JSON.parse(fs.readFileSync(path.join(dir, arquivo), "utf8")) as {
        id: string;
        tela: string;
        licoes: unknown[];
      };
      return { arquivo, id: j.id, tela: j.tela, aulas: j.licoes.length };
    })
    .filter((m) => m.tela.startsWith("/app/"));
}

/** Toda pasta de `app/app/**` que tem `page.tsx`, como rota (`/app/companies/[id]`). */
export function lerRotasDoApp(raiz: string): string[] {
  const base = path.join(raiz, "app", "app");
  const rotas: string[] = [];
  const andar = (dir: string, segs: string[]) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      // Pastas privadas (`_components`) não viram rota; grupos `(x)` somem da URL.
      if (e.name.startsWith("_")) continue;
      const proximo = e.name.startsWith("(") ? segs : [...segs, e.name];
      andar(path.join(dir, e.name), proximo);
    }
    if (fs.existsSync(path.join(dir, "page.tsx"))) rotas.push("/" + ["app", ...segs].join("/"));
  };
  andar(base, []);
  return rotas.sort();
}

export function gerarArquivosDoIndice(raiz: string): { importacoes: string; aulasPorTela: string } {
  const modulos = lerModulos(raiz);
  const rotas = lerRotasDoApp(raiz);
  const nome = (i: number) => `m${String(i).padStart(2, "0")}`;

  const importacoes =
    CABECALHO +
    "//\n// Só do servidor: importa o texto inteiro do curso. O navegador usa `aulas-por-tela.gerado.ts`.\n\n" +
    modulos.map((m, i) => `import ${nome(i)} from "@/curso/licoes/${m.arquivo}";`).join("\n") +
    "\n\n/** Os módulos do curso com tela em `/app`, como estão no JSON (validados por `lib/ajuda/curso.ts`). */\n" +
    "export const MODULOS_DO_CURSO: readonly unknown[] = [\n" +
    modulos.map((_, i) => `  ${nome(i)},`).join("\n") +
    "\n];\n\n/** As telas de `app/app/**` (pastas com `page.tsx`), com os segmentos dinâmicos pelo nome da pasta. */\n" +
    "export const ROTAS_DO_APP: readonly string[] = [\n" +
    rotas.map((r) => `  ${JSON.stringify(r)},`).join("\n") +
    "\n];\n";

  const aulasPorTela =
    CABECALHO +
    "//\n// Sem importação nenhuma, de propósito: o botão \"Aprenda aqui\" roda no navegador e não\n" +
    "// pode puxar o texto do curso para o pacote dele.\n\n" +
    "/** Tela do módulo (`tela` do curso) → número de aulas. Só a `tela`, nunca a `rota` dos passos. */\n" +
    "export const AULAS_POR_TELA: Readonly<Record<string, number>> = {\n" +
    modulos.map((m) => `  ${JSON.stringify(m.tela)}: ${m.aulas},`).join("\n") +
    "\n};\n";

  return { importacoes, aulasPorTela };
}

export const ARQUIVO_DAS_IMPORTACOES = "lib/ajuda/curso-importacoes.gerado.ts";
export const ARQUIVO_DAS_AULAS_POR_TELA = "lib/ajuda/aulas-por-tela.gerado.ts";
