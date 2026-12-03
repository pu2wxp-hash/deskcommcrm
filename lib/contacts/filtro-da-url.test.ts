import { describe, expect, it } from "vitest";

import { filtroDaUrl } from "./filtro-da-url";

describe("filtroDaUrl", () => {
  it("sem parâmetros, lista sem filtro", () => {
    expect(filtroDaUrl(undefined)).toEqual({ tags: [], modo: undefined });
  });
  it("lê etiqueta única, repetida e separada por vírgula, sem duplicar", () => {
    expect(filtroDaUrl({ tag: "mkt" }).tags).toEqual(["mkt"]);
    expect(filtroDaUrl({ tag: ["mkt", "mkt:ml"] }).tags).toEqual(["mkt", "mkt:ml"]);
    expect(filtroDaUrl({ tag: "mkt, MKT:shopee,mkt" }).tags).toEqual(["mkt", "mkt:shopee"]);
  });
  it("modo só vale e/ou", () => {
    expect(filtroDaUrl({ tag: "a", modo: "ou" }).modo).toBe("ou");
    expect(filtroDaUrl({ tag: "a", modo: "xor" }).modo).toBeUndefined();
  });
  it("respeita o teto do filtro", () => {
    const muitas = Array.from({ length: 40 }, (_, i) => `t${i}`).join(",");
    expect(filtroDaUrl({ tag: muitas }).tags).toHaveLength(20);
  });
});
