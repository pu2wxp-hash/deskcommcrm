import { describe, expect, it } from "vitest";

import { sugestaoAceita } from "./sugestao-de-etiqueta";

describe("sugestaoAceita", () => {
  it("recusa os prefixos automáticos mkt: e enr:", () => {
    expect(sugestaoAceita("mkt:ml")).toBe(false);
    expect(sugestaoAceita("enr:mei")).toBe(false);
  });
  it("aceita as demais, inclusive `mkt` sozinho", () => {
    expect(sugestaoAceita("mkt")).toBe(true);
    expect(sugestaoAceita("vip")).toBe(true);
    expect(sugestaoAceita("mktplace")).toBe(true);
  });
});
