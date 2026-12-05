/**
 * O índice do curso (spec F6, aceites 1, 3 e 4): chave única, links sem dado de
 * demonstração e casamento das rotas dinâmicas reais pelo padrão das pastas.
 */
import { describe, expect, it } from "vitest";

import { AULAS_POR_TELA } from "./aulas-por-tela.gerado";
import { indiceDoCurso, linkDaRota, moduloDaRota, padraoDaRota } from "./curso";
import { ROTAS_DO_APP } from "./curso-importacoes.gerado";

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

describe("índice do curso", () => {
  it("cobre as telas /app do curso, e o mapa do navegador conta as mesmas aulas", () => {
    const { modulos } = indiceDoCurso();
    expect(modulos.length).toBe(Object.keys(AULAS_POR_TELA).length);
    for (const m of modulos) expect(AULAS_POR_TELA[m.tela], m.tela).toBe(m.licoes.length);
    expect(modulos.every((m) => m.tela.startsWith("/app/"))).toBe(true);
  });

  it("aceite 4 — a chave modulo/licao é única no índice inteiro, embora o id da lição se repita", () => {
    const licoes = indiceDoCurso().modulos.flatMap((m) => m.licoes);
    const chaves = licoes.map((l) => l.chave);
    expect(new Set(chaves).size).toBe(chaves.length);
    // O motivo da chave: o id sozinho repete (medido: "conhecendo-a-tela").
    const ids = licoes.map((l) => l.id);
    expect(new Set(ids).size).toBeLessThan(ids.length);
    expect(indiceDoCurso().porChave.size).toBe(licoes.length);
  });

  it("aceite 3 — nenhum link de passo leva a UUID de demonstração ou a rota que não existe", () => {
    const rotas = new Set(ROTAS_DO_APP);
    const passos = indiceDoCurso().modulos.flatMap((m) => m.licoes.flatMap((l) => l.passos));
    expect(passos.length).toBeGreaterThan(1000);
    for (const p of passos) {
      if (p.link === null) continue;
      expect(p.link, p.id).not.toMatch(UUID);
      const [caminho, consulta] = p.link.split("?");
      expect(rotas.has(caminho!), p.link).toBe(true);
      expect(caminho, p.link).not.toContain("[");
      if (consulta) expect(consulta, p.link).toMatch(/^aba=[\w-]+$/);
    }
    // Sem link só fica o passo cuja tela não é de `/app` (o curso manda o leitor ao
    // `/admin` da instalação, que esta Ajuda não alcança) — e ele é raro.
    const semLink = passos.filter((p) => p.link === null);
    expect(semLink.every((p) => p.tela === null)).toBe(true);
    expect(semLink.length).toBeLessThanOrEqual(3);
  });

  it("aceite 1 — 5 rotas dinâmicas reais casam pelo padrão [id] e levam ao módulo da tela-pai", () => {
    const casos: Array<[string, string, string]> = [
      [
        "/app/companies/f1a01002-0000-4000-8000-000000000002",
        "/app/companies/[id]",
        "/app/companies",
      ],
      [
        "/app/ai/followups/be300000-0000-4000-8000-000000000001",
        "/app/ai/followups/[id]",
        "/app/ai/followups",
      ],
      [
        "/app/ai/routers/d1130000-0000-4000-8000-000000000001",
        "/app/ai/routers/[id]",
        "/app/ai/routers",
      ],
      ["/app/people/f1a02003-0000-4000-8000-000000000003", "/app/people/[id]", "/app/people"],
      [
        "/app/lgpd/requests/9e06c2f8-7d35-4b81-b6e4-be7000000004",
        "/app/lgpd/requests/[id]",
        "/app/lgpd/requests",
      ],
    ];
    for (const [rota, padrao, tela] of casos) {
      expect(padraoDaRota(rota), rota).toBe(padrao);
      expect(moduloDaRota(rota)?.tela, rota).toBe(tela);
      expect(linkDaRota(rota), rota).toBe(tela);
    }
  });

  it("a pasta estática vence o segmento dinâmico, e só `aba` sobrevive na consulta", () => {
    expect(padraoDaRota("/app/ai/followups/enrollments/x")).toBe(
      "/app/ai/followups/enrollments/[id]",
    );
    expect(padraoDaRota("/app/settings/tenant/proposals/modelos")).toBe(
      "/app/settings/tenant/proposals/modelos",
    );
    expect(linkDaRota("/app/connections?aba=oficial")).toBe("/app/connections?aba=oficial");
    expect(linkDaRota("/app/inbox?filter=all&id=be100000-0000-4000-8000-000000000005")).toBe(
      "/app/inbox",
    );
    expect(linkDaRota("/app/settings/tags?page=1&busca=fisio")).toBe("/app/settings/tags");
    expect(linkDaRota("/app/nao-existe")).toBeNull();
  });

  it("passo sem rota herda a do anterior; o primeiro herda a tela do módulo", () => {
    const conexoes = indiceDoCurso().porTela.get("/app/connections")!;
    const tipos = conexoes.licoes.find((l) =>
      l.passos.some((p) => p.link === "/app/connections?aba=oficial"),
    )!;
    const i = tipos.passos.findIndex((p) => p.link === "/app/connections?aba=oficial");
    // O passo seguinte ao que abre a aba continua nela até outra rota aparecer.
    expect(tipos.passos[i + 1]?.link).toMatch(/^\/app\/connections/);
    expect(moduloDaRota("/app/connections")?.licoes.length).toBe(
      AULAS_POR_TELA["/app/connections"],
    );
  });

  it("uma tela sem módulo próprio não inventa um — e a busca pela pai é a mais longa", () => {
    expect(moduloDaRota("/app/settings/tenant/proposals/modelos/abc")?.tela).toBe(
      "/app/settings/tenant/proposals/modelos",
    );
    expect(moduloDaRota("/app/settings")).toBeNull();
  });
});
