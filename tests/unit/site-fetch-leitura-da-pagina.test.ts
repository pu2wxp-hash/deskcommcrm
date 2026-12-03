/**
 * A leitura de página de site do enriquecimento das empresas (MP1, D11.3; critério 247).
 *
 * As garantias medidas aqui moram em `lib/prospecting/site-fetch.ts`, que a
 * prospecção já usava: só portas 80/443, só `text/html`, corte por bytes
 * DESCOMPRIMIDOS, sem cookies e recusa de URL com credencial, além da guarda de
 * rede interna. O servidor é local; o `fetchFn` de teste fala com ele pelo
 * `node:http` cru (como o fetch de produção, sem descompressão automática), e a
 * URL pedida continua sendo a do site — é ela que a guarda julga.
 */
import { createServer, request as pedidoHttp, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lerPaginaDoSite, recusarSSRF, type VerificadorDeHost } from "@/lib/prospecting/site-fetch";

const LIBERADO: VerificadorDeHost = async () => {};

type Rota = (cabecalhos: IncomingHttpHeaders) => { status: number; headers?: Record<string, string>; corpo?: Buffer | string };

let servidor: Server;
let porta = 0;
const rotas = new Map<string, Rota>();
const pedidos: Array<{ caminho: string; cabecalhos: IncomingHttpHeaders }> = [];

beforeAll(async () => {
  servidor = createServer((req, res) => {
    const caminho = req.url ?? "/";
    pedidos.push({ caminho, cabecalhos: req.headers });
    const rota = rotas.get(caminho);
    if (!rota) {
      res.writeHead(404, { "content-type": "text/html" }).end("nada");
      return;
    }
    const r = rota(req.headers);
    res.writeHead(r.status, r.headers ?? {});
    res.end(r.corpo ?? "");
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  porta = (servidor.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((ok) => servidor.close(() => ok()));
});

/** Conta as chamadas e leva o pedido ao servidor local, sem descomprimir nada. */
function fetchLocal(): { fetchFn: typeof fetch; chamadas: string[] } {
  const chamadas: string[] = [];
  const fetchFn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    chamadas.push(url.href);
    const cabecalhos = Object.fromEntries(new Headers(init.headers).entries());
    return await new Promise<Response>((ok, erro) => {
      const req = pedidoHttp(
        { host: "127.0.0.1", port: porta, path: url.pathname + url.search, method: "GET", headers: cabecalhos },
        (res) => {
          const h = new Headers();
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(", ") : v);
          ok(new Response(Readable.toWeb(res) as ReadableStream, { status: res.statusCode ?? 502, headers: h }));
        },
      );
      req.once("error", erro);
      req.end();
    });
  }) as typeof fetch;
  return { fetchFn, chamadas };
}

const HTML = { "content-type": "text/html; charset=utf-8" };

describe("lerPaginaDoSite — o que a guarda recusa antes de qualquer conexão", () => {
  it("porta fora de 80/443 (6379 do Redis) é recusada, sem fetch", async () => {
    const { fetchFn, chamadas } = fetchLocal();
    const r = await lerPaginaDoSite("http://loja.test:6379/", { fetchFn, verificar: LIBERADO });
    expect(r).toEqual({ ok: false, motivo: "bloqueada", detalhe: "porta-bloqueada" });
    expect(chamadas).toEqual([]);
    expect(recusarSSRF("http://loja.test:80/")).toBeNull();
    expect(recusarSSRF("https://loja.test:443/")).toBeNull();
    expect(recusarSSRF("https://loja.test:8443/")).toBe("porta-bloqueada");
  });

  it("redirecionamento para a porta 6379 é recusado no segundo salto", async () => {
    rotas.set("/vai-pro-redis", () => ({ status: 302, headers: { location: "http://loja.test:6379/" } }));
    const { fetchFn, chamadas } = fetchLocal();
    const r = await lerPaginaDoSite("http://loja.test/vai-pro-redis", { fetchFn, verificar: LIBERADO });
    expect(r).toMatchObject({ ok: false, motivo: "bloqueada", detalhe: "porta-bloqueada" });
    expect(chamadas).toHaveLength(1);
  });

  it.each([
    "http://169.254.169.254/latest/meta-data/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:7f00:1]/",
    "http://127.0.0.1/",
    "http://10.0.0.5/",
    "http://localhost/",
  ])("rede interna %s é recusada pela guarda padrão, sem fetch", async (url) => {
    const { fetchFn, chamadas } = fetchLocal();
    const r = await lerPaginaDoSite(url, { fetchFn });
    expect(r.ok).toBe(false);
    expect(r.ok === false && r.motivo).toBe("bloqueada");
    expect(chamadas).toEqual([]);
  });

  it("URL com credencial é recusada, sem fetch", async () => {
    const { fetchFn, chamadas } = fetchLocal();
    const r = await lerPaginaDoSite("http://usuario:senha@loja.test/", { fetchFn, verificar: LIBERADO });
    expect(r).toEqual({ ok: false, motivo: "bloqueada", detalhe: "credencial-na-url" });
    expect(chamadas).toEqual([]);
  });
});

describe("lerPaginaDoSite — o que chega do servidor", () => {
  it("só text/html: uma imagem não tem o corpo lido", async () => {
    rotas.set("/logo", () => ({ status: 200, headers: { "content-type": "image/png" }, corpo: Buffer.alloc(1000, 1) }));
    const { fetchFn } = fetchLocal();
    const r = await lerPaginaDoSite("http://loja.test/logo", { fetchFn, verificar: LIBERADO });
    expect(r).toEqual({ ok: false, motivo: "tipo", detalhe: "image/png" });
  });

  it("text/html com charset é lido; text/plain só quando pedido (robots.txt)", async () => {
    rotas.set("/", () => ({ status: 200, headers: HTML, corpo: "<a href='mailto:contato@loja.test'>fale</a>" }));
    rotas.set("/robots.txt", () => ({ status: 200, headers: { "content-type": "text/plain" }, corpo: "User-agent: *\nDisallow:" }));
    const { fetchFn } = fetchLocal();
    const pagina = await lerPaginaDoSite("http://loja.test/", { fetchFn, verificar: LIBERADO });
    expect(pagina.ok && pagina.html).toContain("contato@loja.test");
    const robotsComoPagina = await lerPaginaDoSite("http://loja.test/robots.txt", { fetchFn, verificar: LIBERADO });
    expect(robotsComoPagina).toMatchObject({ ok: false, motivo: "tipo" });
    const robots = await lerPaginaDoSite("http://loja.test/robots.txt", { fetchFn, verificar: LIBERADO, tiposAceitos: ["text/plain"] });
    expect(robots.ok && robots.html).toContain("Disallow");
  });

  it("bomba gzip: 50 MB descomprimidos param em 200 KB", async () => {
    const bomba = gzipSync(Buffer.alloc(50_000_000, 0x61));
    expect(bomba.byteLength).toBeLessThan(200_000);
    rotas.set("/bomba", () => ({ status: 200, headers: { ...HTML, "content-encoding": "gzip" }, corpo: bomba }));
    const { fetchFn } = fetchLocal();
    const t0 = Date.now();
    const r = await lerPaginaDoSite("http://loja.test/bomba", { fetchFn, verificar: LIBERADO });
    expect(r.ok).toBe(true);
    expect(r.ok && r.html.length).toBe(200_000);
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it("página gzip pequena é descomprimida e lida (antes saía ilegível)", async () => {
    rotas.set("/gz", () => ({ status: 200, headers: { ...HTML, "content-encoding": "gzip" }, corpo: gzipSync("<p>WhatsApp (11) 98888-7777</p>") }));
    const { fetchFn } = fetchLocal();
    const r = await lerPaginaDoSite("http://loja.test/gz", { fetchFn, verificar: LIBERADO });
    expect(r.ok && r.html).toBe("<p>WhatsApp (11) 98888-7777</p>");
  });

  it("codificação desconhecida: corpo vazio", async () => {
    rotas.set("/zstd", () => ({ status: 200, headers: { ...HTML, "content-encoding": "zstd" }, corpo: "lixo" }));
    const { fetchFn } = fetchLocal();
    const r = await lerPaginaDoSite("http://loja.test/zstd", { fetchFn, verificar: LIBERADO });
    expect(r.ok && r.html).toBe("");
  });

  it("sem cookies: o Set-Cookie do primeiro salto não volta no segundo", async () => {
    rotas.set("/entrada", () => ({ status: 302, headers: { location: "/contato", "set-cookie": "sessao=abc123; Path=/" } }));
    rotas.set("/contato", () => ({ status: 200, headers: HTML, corpo: "<p>ok</p>" }));
    pedidos.length = 0;
    const { fetchFn } = fetchLocal();
    const r = await lerPaginaDoSite("http://loja.test/entrada", { fetchFn, verificar: LIBERADO });
    expect(r.ok).toBe(true);
    expect(pedidos.map((p) => p.caminho)).toEqual(["/entrada", "/contato"]);
    expect(pedidos.every((p) => p.cabecalhos.cookie === undefined)).toBe(true);
  });

  it("4xx sai como http, nunca lança", async () => {
    const { fetchFn } = fetchLocal();
    const r = await lerPaginaDoSite("http://loja.test/nao-existe", { fetchFn, verificar: LIBERADO });
    expect(r).toEqual({ ok: false, motivo: "http", detalhe: "HTTP 404" });
  });
});
