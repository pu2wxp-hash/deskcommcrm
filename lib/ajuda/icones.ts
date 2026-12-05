/**
 * O ícone e a cor de cada aula no painel "Aprenda aqui" (spec F6 §5.2).
 *
 * O curso não diz ícone nenhum: ele sai das palavras do título e do `id` da
 * aula, na ordem desta tabela (o primeiro grupo que casa vence). Sem casamento,
 * livro. A cor sai da POSIÇÃO da aula no módulo, só para o fundo do ícone
 * (ícone branco, todas com contraste ≥ 3:1 sobre o branco) — nunca para texto.
 */

export type IconeDaAula = "olho" | "escudo" | "relogio" | "brilho" | "lapis" | "grade" | "livro";

/**
 * Palavras inteiras, já sem acento e em minúsculas. A ORDEM decide o empate e
 * foi medida contra o molde aprovado (Conexões e Inbox, 15 aulas): "Renomear,
 * pausar e excluir" é lápis, e por isso o lápis vem antes do relógio; "abas",
 * "nota" e "atalhos" entram porque o molde deu grade, lápis e brilho a essas aulas.
 */
const TABELA: ReadonlyArray<readonly [IconeDaAula, readonly string[]]> = [
  ["olho", ["conhecendo", "tela"]],
  ["escudo", ["proteger", "protecao", "bloqueio"]],
  ["lapis", ["renomear", "editar", "nota"]],
  ["relogio", ["pausa", "pausar", "agendar", "horario"]],
  ["brilho", ["ia", "agente", "atalhos"]],
  ["grade", ["canal", "canais", "tipos", "abas"]],
];

const semAcento = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

export function iconeDaAula(titulo: string, id: string): IconeDaAula {
  const palavras = new Set(
    semAcento(`${titulo} ${id}`)
      .split(/[^a-z0-9]+/)
      .filter(Boolean),
  );
  for (const [icone, chaves] of TABELA) {
    if (chaves.some((k) => palavras.has(k))) return icone;
  }
  return "livro";
}

/** A paleta das aulas, pela posição (0 → azul). Só fundo de ícone. */
export const CORES_DAS_AULAS = [
  "#2563eb",
  "#7c3aed",
  "#0f766e",
  "#c2410c",
  "#b45309",
  "#be185d",
] as const;

export const corDaAula = (posicao: number): string =>
  CORES_DAS_AULAS[posicao % CORES_DAS_AULAS.length]!;
