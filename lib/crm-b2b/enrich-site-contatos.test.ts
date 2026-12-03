/**
 * Critério 247 (MP1, D11.3) — contatos do site, com os sites SIMULADOS por um
 * servidor local (nenhuma rede de verdade).
 *
 *   - acha contato@dominio, um wa.me/55119…, um tel: fixo e um número no texto;
 *   - recusa 169.254.169.254, [::ffff:127.0.0.1] e a porta 6379 sem conectar;
 *     sobrevive a uma bomba gzip; respeita o robots.txt (o DNS rebinding é medido
 *     em tests/unit/site-fetch-rebinding.test.ts, no mesmo `lerPaginaDoSite`);
 *   - grava e-mail e telefone só se vazios, todo achado em contatos_extras, e põe
 *     o WhatsApp do site na ficha do contato principal.
 */
import { createServer, request as pedidoHttp, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { BancoFalso } from "@/lib/crm-b2b/banco-falso.test-helper";
import {
  extrairContatos,
  leitorDeSite,
  melhorEmail,
  numerosNoTexto,
  paginasDeContato,
  regrasDoRobots,
  robotsPermite,
  rodarSiteDaOrganizacao,
} from "@/lib/crm-b2b/enrich-site-contatos";
import type { VerificadorDeHost } from "@/lib/prospecting/site-fetch";

const ORG = "00000000-0000-4000-8000-0000000000b1";
const AGORA = new Date("2026-12-03T15:00:00.000Z");
const LIBERADO: VerificadorDeHost = async () => {};

const HOME = `<html><head><title>Padaria Exemplo</title></head><body>
<header><a href="/contato">Contato</a> <a href="/privado/fale">Fale conosco</a> <a href="https://outro.test/contato">parceiro</a></header>
<p>Peça pelo <a href="https://wa.me/5511987654321?text=Oi">WhatsApp</a> ou ligue <a href="tel:+55-11-3333-4444">(11) 3333-4444</a>.</p>
<p>Atendimento: (11) 97777-6666. CNPJ 12.345.678/0001-90, CEP 01310-100.</p>
<p>Escreva: <a href="mailto:contato@padariaexemplo.com.br?subject=Oi">contato@padariaexemplo.com.br</a>,
<a href="mailto:dono.padaria@gmail.com">dono</a>; parceiro: alguem@outrodominio.com</p>
</body></html>`;

const CONTATO = `<html><body><h1>Fale com a gente</h1>
<p>Vendas: vendas@padariaexemplo.com.br — <a href="https://api.whatsapp.com/send?phone=5511912345678">WhatsApp vendas</a></p>
</body></html>`;

type Resposta = { status: number; headers?: Record<string, string>; corpo?: Buffer | string };
let servidor: Server;
let porta = 0;
const rotas = new Map<string, Resposta>();
const pedidos: string[] = [];

beforeAll(async () => {
  servidor = createServer((req, res) => {
    const chave = `${req.headers["x-host-pedido"]}${req.url}`;
    pedidos.push(chave);
    const r = rotas.get(chave);
    if (!r) {
      res.writeHead(404, { "content-type": "text/html" }).end("nada");
      return;
    }
    res.writeHead(r.status, r.headers ?? {}).end(r.corpo ?? "");
  });
  await new Promise<void>((ok) => servidor.listen(0, "127.0.0.1", ok));
  porta = (servidor.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((ok) => servidor.close(() => ok()));
});
beforeEach(() => {
  rotas.clear();
  pedidos.length = 0;
});

/** O fetch de teste: qualquer host vai para o servidor local, pelo `node:http` cru (sem descompressão automática). */
const chamadas: string[] = [];
const fetchLocal = (async (input: string | URL | Request, init: RequestInit = {}) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  chamadas.push(url.href);
  const cabecalhos = { ...Object.fromEntries(new Headers(init.headers).entries()), "x-host-pedido": url.host };
  return await new Promise<Response>((ok, erro) => {
    const req = pedidoHttp({ host: "127.0.0.1", port: porta, path: url.pathname + url.search, headers: cabecalhos }, (res) => {
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h.set(k, Array.isArray(v) ? v.join(", ") : v);
      ok(new Response(Readable.toWeb(res) as ReadableStream, { status: res.statusCode ?? 502, headers: h }));
    });
    req.once("error", erro);
    req.end();
  });
}) as typeof fetch;

const HTML = { "content-type": "text/html; charset=utf-8" };

function site(host: string, caminhos: Record<string, Resposta>): void {
  for (const [caminho, r] of Object.entries(caminhos)) rotas.set(`${host}${caminho}`, r);
}

function empresa(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: crypto.randomUUID(),
    organization_id: ORG,
    website: "https://padariaexemplo.com.br",
    phone: null,
    email: null,
    contatos_extras: [],
    brasilapi_raw: { opcao_pelo_mei: false, codigo_natureza_juridica: "2062" },
    enrichment_status: "completed",
    maps_estado: null,
    site_consultado_em: null,
    created_at: "2026-12-01T10:00:00.000Z",
    ...over,
  };
}

function banco(empresas: Record<string, unknown>[], contatos: Record<string, unknown>[] = []) {
  return new BancoFalso({
    agora: () => AGORA,
    linhas: { companies: empresas, company_people: [], contacts: contatos, contact_phones: [] },
  });
}

async function rodar(db: BancoFalso, verificar: VerificadorDeHost = LIBERADO) {
  chamadas.length = 0;
  return rodarSiteDaOrganizacao(db.cliente, ORG, {
    leitor: leitorDeSite({ fetchFn: fetchLocal, verificar }),
    agora: () => AGORA,
    prazo: AGORA.getTime() + 60_000,
  });
}

describe("extração (pura)", () => {
  it("acha contato@dominio, o wa.me, o tel: fixo e o número no texto; ignora CNPJ, CEP e e-mail de outro domínio", () => {
    const achados = extrairContatos(HOME, "https://padariaexemplo.com.br/");
    const valores = achados.map((a) => `${a.tipo}:${a.valor}`);
    expect(valores).toContain("email:contato@padariaexemplo.com.br");
    expect(valores).toContain("email:dono.padaria@gmail.com"); // provedor comum, num mailto:
    expect(valores).toContain("whatsapp:+5511987654321");
    expect(valores).toContain("fixo:+551133334444");
    expect(valores).toContain("celular:+5511977776666");
    expect(valores.join(" ")).not.toContain("outrodominio");
    expect(valores.some((v) => v.includes("1234567800") || v.includes("01310100"))).toBe(false);
  });

  it("provedor comum só entra pelo mailto:; no texto, só o domínio do site", () => {
    const a = extrairContatos("<p>fulano@gmail.com e sicrano@padariaexemplo.com.br</p>", "https://www.padariaexemplo.com.br/");
    expect(a.map((x) => x.valor)).toEqual(["sicrano@padariaexemplo.com.br"]);
  });

  it("os três formatos de link de WhatsApp", () => {
    const html = `<a href="https://wa.me/5511911112222">a</a><a href="https://api.whatsapp.com/send?phone=5511933334444&text=x">b</a><a href="whatsapp://send?phone=5511955556666">c</a>`;
    expect(extrairContatos(html, "https://x.test/").map((a) => a.valor)).toEqual(["+5511911112222", "+5511933334444", "+5511955556666"]);
  });

  it("números no texto pedem DDD com separador ou parênteses", () => {
    expect(numerosNoTexto("(11) 99999-8888 · 11 3333-4444 · +55 21 98888-7777 · 11999998888 · 3333-4444")).toEqual([
      "+5511999998888",
      "+551133334444",
      "+5521988887777",
    ]);
  });

  it("páginas de contato: mesmo site, no máximo 2, sem a própria inicial", () => {
    expect(paginasDeContato(HOME, "https://padariaexemplo.com.br/")).toEqual([
      "https://padariaexemplo.com.br/contato",
      "https://padariaexemplo.com.br/privado/fale",
    ]);
  });

  it("e-mail preferido: contato@ do domínio antes de qualquer outro", () => {
    const achados = [
      { tipo: "email" as const, valor: "joao@padariaexemplo.com.br", origem: "site" as const },
      { tipo: "email" as const, valor: "vendas@padariaexemplo.com.br", origem: "site" as const },
      { tipo: "email" as const, valor: "contato@padariaexemplo.com.br", origem: "site" as const },
    ];
    expect(melhorEmail(achados, "padariaexemplo.com.br")).toBe("contato@padariaexemplo.com.br");
  });

  it("robots.txt: grupo *, regra mais longa vence, Allow empata a favor", () => {
    const regras = regrasDoRobots("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /privado\nAllow: /privado/publico\n");
    expect(robotsPermite(regras, "https://x.test/")).toBe(true);
    expect(robotsPermite(regras, "https://x.test/privado/fale")).toBe(false);
    expect(robotsPermite(regras, "https://x.test/privado/publico/a")).toBe(true);
    expect(robotsPermite(regrasDoRobots("User-agent: *\nDisallow: /\n"), "https://x.test/")).toBe(false);
    expect(robotsPermite(regrasDoRobots("User-agent: *\nDisallow:\n"), "https://x.test/")).toBe(true);
  });
});

describe("a leitura do site (critério 247)", () => {
  it("lê a inicial e a página de contato, respeita o robots.txt e grava tudo", async () => {
    site("padariaexemplo.com.br", {
      "/robots.txt": { status: 200, headers: { "content-type": "text/plain" }, corpo: "User-agent: *\nDisallow: /privado\n" },
      "/": { status: 200, headers: HTML, corpo: HOME },
      "/contato": { status: 200, headers: HTML, corpo: CONTATO },
    });
    const e = empresa({
      contatos_extras: [{ tipo: "celular", valor: "+5511944445555", origem: "maps", encontrado_em: "2026-12-02T10:00:00.000Z" }],
    });
    const contato = { id: crypto.randomUUID(), organization_id: ORG, company_id: e.id, person_id: null, phone_number: null, email: null, tags: [], is_merged_into: null, is_anonymized: false, created_at: "2026-12-01T10:00:00.000Z" };
    const db = banco([e], [contato]);
    const [r] = await rodar(db);

    expect(r).toMatchObject({ estado: "lido", efeito: true, email: true, telefone: true, paginas: 2 });
    expect(pedidos).toEqual(["padariaexemplo.com.br/robots.txt", "padariaexemplo.com.br/", "padariaexemplo.com.br/contato"]);
    expect(pedidos.some((p) => p.includes("/privado"))).toBe(false);

    const gravada = db.tabela("companies")[0]!;
    expect(gravada.email).toBe("contato@padariaexemplo.com.br");
    expect(gravada.phone).toBe("+5511987654321"); // o WhatsApp vem antes do celular e do fixo
    expect(gravada.site_consultado_em).toBe(AGORA.toISOString());
    const extras = (gravada.contatos_extras as Array<{ tipo: string; valor: string; origem: string }>).map((i) => `${i.tipo}:${i.valor}:${i.origem}`);
    expect(extras).toEqual(
      expect.arrayContaining([
        "celular:+5511944445555:maps",
        "email:contato@padariaexemplo.com.br:site",
        "email:dono.padaria@gmail.com:site",
        "email:vendas@padariaexemplo.com.br:site",
        "whatsapp:+5511987654321:site",
        "whatsapp:+5511912345678:site",
        "fixo:+551133334444:site",
        "celular:+5511977776666:site",
      ]),
    );

    // Ficha: o WhatsApp do site vence o celular do Maps; o resto vai para contact_phones com o rótulo.
    const ficha = db.tabela("contacts")[0]!;
    expect(ficha.phone_number).toBe("+5511987654321");
    expect(ficha.tags).toEqual(expect.arrayContaining(["enr:fone-empresa", "enr:com-site", "enr:com-whatsapp"]));
    const rotulos = db.tabela("contact_phones").map((p) => `${p.phone_number}:${p.rotulo}`);
    expect(rotulos).toEqual(expect.arrayContaining(["+5511944445555:Celular do Maps", "+551133334444:Fixo do site"]));
  });

  it("e-mail e telefone preenchidos não são trocados; o achado vai só para contatos_extras", async () => {
    site("padariaexemplo.com.br", { "/": { status: 200, headers: HTML, corpo: HOME } });
    const db = banco([empresa({ email: "financeiro@padariaexemplo.com.br", phone: "+551122223333" })]);
    const [r] = await rodar(db);
    expect(r).toMatchObject({ email: false, telefone: false, efeito: true });
    const gravada = db.tabela("companies")[0]!;
    expect(gravada.email).toBe("financeiro@padariaexemplo.com.br");
    expect(gravada.phone).toBe("+551122223333");
    expect((gravada.contatos_extras as unknown[]).length).toBeGreaterThan(3);
  });

  it("robots.txt que proíbe tudo: só o robots.txt é lido", async () => {
    site("padariaexemplo.com.br", {
      "/robots.txt": { status: 200, headers: { "content-type": "text/plain" }, corpo: "User-agent: *\nDisallow: /\n" },
      "/": { status: 200, headers: HTML, corpo: HOME },
    });
    const db = banco([empresa()]);
    const [r] = await rodar(db);
    expect(r).toMatchObject({ estado: "robots", efeito: false });
    expect(pedidos).toEqual(["padariaexemplo.com.br/robots.txt"]);
    expect(db.tabela("companies")[0]!.site_consultado_em).toBe(AGORA.toISOString());
  });

  it.each([
    ["metadados da nuvem", "http://169.254.169.254/latest/meta-data/"],
    ["IPv4 mapeado em IPv6", "http://[::ffff:127.0.0.1]/"],
    ["IPv4 mapeado em IPv6, por extenso", "http://[::ffff:7f00:1]/"],
    ["porta do Redis", "http://padariaexemplo.com.br:6379/"],
  ])("recusa %s sem abrir conexão", async (_nome, website) => {
    const db = banco([empresa({ website })]);
    const [r] = await rodar(db, undefined);
    expect(r).toMatchObject({ estado: "bloqueado", efeito: false });
    expect(chamadas).toEqual([]);
    expect(pedidos).toEqual([]);
    expect(db.tabela("companies")[0]!.site_consultado_em).toBe(AGORA.toISOString());
  });

  it("bomba gzip: a leitura termina, corta em 200 KB e não grava lixo", async () => {
    const bomba = gzipSync(Buffer.alloc(50_000_000, 0x20));
    site("padariaexemplo.com.br", { "/": { status: 200, headers: { ...HTML, "content-encoding": "gzip" }, corpo: bomba } });
    const db = banco([empresa()]);
    const t0 = Date.now();
    const [r] = await rodar(db);
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(r).toMatchObject({ estado: "sem_contato", efeito: false });
  });

  it("site fora do ar volta no dia seguinte, não em 180 dias", async () => {
    site("padariaexemplo.com.br", { "/": { status: 503, headers: HTML, corpo: "fora" } });
    const db = banco([empresa()]);
    const [r] = await rodar(db);
    expect(r?.estado).toBe("fora_do_ar");
    const proxima = Date.parse(db.tabela("companies")[0]!.site_consultado_em as string) + 180 * 24 * 3600 * 1000;
    expect(proxima - AGORA.getTime()).toBe(24 * 3600 * 1000);
  });

  it("fila: MEI, Receita na fila, lido há menos de 180 dias e sem site ficam fora; no máximo 3", async () => {
    site("padariaexemplo.com.br", { "/": { status: 200, headers: HTML, corpo: "<p>nada</p>" } });
    const fora = [
      empresa({ brasilapi_raw: { opcao_pelo_mei: true } }),
      empresa({ brasilapi_raw: { codigo_natureza_juridica: "2135" } }),
      empresa({ enrichment_status: "pending" }),
      empresa({ site_consultado_em: "2026-10-01T00:00:00.000Z" }),
      empresa({ website: null }),
      empresa({ organization_id: "00000000-0000-4000-8000-0000000000c9" }),
    ];
    const dentro = [
      empresa({ site_consultado_em: "2026-01-01T00:00:00.000Z" }),
      empresa({ enrichment_status: "failed" }),
      empresa(),
      empresa(),
    ];
    const db = banco([...fora, ...dentro]);
    const r = await rodar(db);
    expect(r).toHaveLength(3);
    const lidas = new Set(r.map((x) => x.companyId));
    for (const f of fora) expect(lidas.has(f.id as string)).toBe(false);
  });
});
