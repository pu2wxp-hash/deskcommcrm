/**
 * DNS rebinding na leitura de página de site (MP1, D11.3; critério 247).
 *
 * O domínio responde um IP público às duas consultas da guarda e o IP do
 * próprio servidor (127.0.0.1) à terceira, a do fetch. O fetch de produção
 * (`fetchDeSiteComDnsFixado`) resolve, julga e PRENDE o endereço ao socket:
 * a terceira resposta é recusada e nenhuma conexão é aberta. Sem rede: o
 * `lookup` do Node é substituído.
 */
import type * as DnsPromises from "node:dns/promises";
import { describe, expect, it, vi } from "vitest";

const respostas: string[] = [];
vi.mock("node:dns/promises", async (original) => {
  const real = await original<typeof DnsPromises>();
  const lookup = vi.fn(async () => {
    const proximo = respostas.shift() ?? "127.0.0.1";
    return [{ address: proximo, family: 4 }];
  });
  return { ...real, default: { ...real, lookup }, lookup };
});

import { lerPaginaDoSite } from "@/lib/prospecting/site-fetch";

describe("DNS rebinding", () => {
  it("público para a guarda, privado para o fetch: recusado sem conexão", async () => {
    respostas.push("93.184.216.34", "93.184.216.34", "127.0.0.1");
    const r = await lerPaginaDoSite("http://rebind.test/");
    expect(r).toEqual({ ok: false, motivo: "bloqueada", detalhe: "unsafe_url:private_ip" });
    expect(respostas).toEqual([]);
  });

  it("privado logo na primeira resposta: a guarda recusa antes do fetch", async () => {
    respostas.push("169.254.169.254", "169.254.169.254");
    const r = await lerPaginaDoSite("http://metadados.test/");
    expect(r).toMatchObject({ ok: false, motivo: "bloqueada" });
  });
});
