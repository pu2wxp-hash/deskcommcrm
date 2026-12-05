/**
 * O ícone e a cor das aulas reproduzem o molde aprovado (F6 §5.2): as 15 aulas
 * de Conexões e da Inbox, com o ícone que o molde desenhou para cada uma.
 */
import { describe, expect, it } from "vitest";

import { indiceDoCurso } from "./curso";
import { CORES_DAS_AULAS, corDaAula, iconeDaAula } from "./icones";

const MOLDE: Record<string, string[]> = {
  "/app/connections": ["olho", "brilho", "lapis", "escudo", "relogio", "grade"],
  "/app/inbox": ["olho", "grade", "livro", "livro", "livro", "lapis", "relogio", "livro", "brilho"],
};

describe("ícone e cor das aulas", () => {
  it.each(Object.entries(MOLDE))("%s tem os ícones do molde", (tela, esperados) => {
    const m = indiceDoCurso().porTela.get(tela)!;
    expect(m.licoes.map((l) => iconeDaAula(l.titulo, l.id))).toEqual(esperados);
  });

  it("a tabela da spec: cada grupo de palavras dá o seu ícone; sem casamento, livro", () => {
    expect(iconeDaAula("Conhecendo a tela", "x")).toBe("olho");
    expect(iconeDaAula("Proteger o número contra bloqueio", "x")).toBe("escudo");
    expect(iconeDaAula("Agendar uma pausa", "x")).toBe("relogio");
    expect(iconeDaAula("Horário de atendimento", "x")).toBe("relogio");
    expect(iconeDaAula("Liberar a IA aos poucos", "x")).toBe("brilho");
    expect(iconeDaAula("Criar um agente", "x")).toBe("brilho");
    expect(iconeDaAula("Editar um modelo", "x")).toBe("lapis");
    expect(iconeDaAula("Os outros tipos de canal", "x")).toBe("grade");
    expect(iconeDaAula("Lendo o histórico", "lendo-o-historico")).toBe("livro");
    // `ia` só como palavra inteira: "inicial", "media" não viram brilho.
    expect(iconeDaAula("Tela inicial e média", "x")).toBe("olho");
    expect(iconeDaAula("Mensagem inicial de mídia", "x")).toBe("livro");
  });

  it("a cor sai da posição, na paleta da spec, e se repete depois da sexta", () => {
    expect(CORES_DAS_AULAS).toEqual([
      "#2563eb",
      "#7c3aed",
      "#0f766e",
      "#c2410c",
      "#b45309",
      "#be185d",
    ]);
    expect(corDaAula(0)).toBe("#2563eb");
    expect(corDaAula(6)).toBe("#2563eb");
    expect(corDaAula(8)).toBe("#0f766e");
  });
});
