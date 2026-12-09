/**
 * CONFIRMAÇÃO DE TELEFONE POR MENSAGEM RECEBIDA — a aba Cobrança › Outro sistema,
 * pela tela (critério 259).
 *
 * C1 com o recurso desligado na instalação, a tela avisa e aponta Sistema.
 * C2 o dono do servidor escolhe o número (só os conectados por QR, agrupados pela
 *    organização, com o estado da sessão) e a frase; salva; a linha da instalação
 *    guarda a organização, a sessão e a frase; a auditoria registra
 *    `platform.numero_de_confirmacao_alterado`; e a rota da conferência passa a
 *    responder o número, com a mesma chave da consulta de assinaturas.
 * C3 escolher uma sessão parada: a tela diz o estado, e a rota responde `null`.
 *
 * Linhas da instalação são globais: a spec fotografa e devolve no fim. Evidências
 * em `evidence/v121-confirmacao-por-mensagem/`.
 */
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";

import pg from "pg";

import { test, expect, type APIRequestContext } from "./helpers/test";
import { db, fotografarChaves, restaurarChaves, type FotoDasChaves } from "./helpers/cobranca";
import { lerCreds, loginComoDono } from "./helpers/login-admin";
import { afirmarDonoDoServidor } from "./utils/precondicao";
import { gerarChave } from "../../lib/cobranca/consulta-de-assinaturas";
import { credenciaisSupabaseDeTeste } from "../../scripts/lib/env-de-teste";

const EVIDENCIA = "evidence/v121-confirmacao-por-mensagem";
const LINHAS = [
  "CONSULTA_ASSINATURAS_CHAVE_SHA256",
  "CONSULTA_ASSINATURAS_PROVEDOR",
  "CONSULTA_ASSINATURAS_ULTIMA",
  "CONFIRMACAO_POR_MENSAGEM",
  "MODULO_CONFIRMACAO_POR_MENSAGEM",
];
const FRASE = "Confirmar meu cadastro no Sistema X";

const pool = new pg.Pool({ connectionString: credenciaisSupabaseDeTeste().dbUrl, max: 2 });
const sufixo = randomUUID().slice(0, 8);
const orgConfirmacao = randomUUID();
const orgOutra = randomUUID();
const sessaoLigada = randomUUID();
const sessaoParada = randomUUID();
const NUMERO = `55119${sufixo.replace(/\D/g, "0").padEnd(8, "0").slice(0, 8)}`;
let chave = "";
let foto: FotoDasChaves = [];
let fotoDasLinhas: Array<Record<string, unknown>> = [];

test.describe.configure({ mode: "serial", timeout: 240_000 });

test.beforeAll(async () => {
  mkdirSync(EVIDENCIA, { recursive: true });
  execFileSync("npx", ["tsx", "scripts/seed-e2e-system-update.ts"], { stdio: "inherit" });
  await afirmarDonoDoServidor(lerCreds().users.dono!.email);

  foto = await fotografarChaves();
  const antes = await db.from("platform_config").select("*").in("chave", LINHAS);
  if (antes.error) throw antes.error;
  fotoDasLinhas = antes.data as Array<Record<string, unknown>>;
  await db.from("platform_config").delete().in("chave", LINHAS);

  const nova = gerarChave();
  chave = nova.texto;
  const linhas = await db.from("platform_config").upsert(
    [
      { chave: "MODULO_COBRANCA", valor: "ligado", eh_segredo: false, semeado_do_env: false },
      {
        chave: "CONSULTA_ASSINATURAS_CHAVE_SHA256",
        valor: nova.hash,
        eh_segredo: false,
        semeado_do_env: false,
      },
    ],
    { onConflict: "chave" },
  );
  if (linhas.error) throw linhas.error;

  await pool.query(
    `insert into public.organizations (id, slug, legal_name, display_name, onboarded_at)
       values ($1, $2, 'Confirmação de cadastro E2E', 'Confirmação de cadastro E2E', now()),
              ($3, $4, 'Outra Empresa E2E', 'Outra Empresa E2E', now())`,
    [orgConfirmacao, `conf-${sufixo}`, orgOutra, `outra-${sufixo}`],
  );
  await pool.query(
    `insert into public.channel_sessions (id, organization_id, waha_session_name, webhook_secret_encrypted, status, phone_number)
       values ($1, $2, $3, '\\x00'::bytea, 'WORKING', $4),
              ($5, $6, $7, '\\x00'::bytea, 'STOPPED', '5511900002222')`,
    [
      sessaoLigada,
      orgConfirmacao,
      `conf-${sufixo}`,
      NUMERO,
      sessaoParada,
      orgOutra,
      `outra-${sufixo}`,
    ],
  );
});

test.afterAll(async () => {
  await db.from("platform_config").delete().in("chave", LINHAS);
  if (fotoDasLinhas.length > 0) await db.from("platform_config").insert(fotoDasLinhas);
  await restaurarChaves(foto);
  await pool.query("delete from public.channel_sessions where id = any($1)", [
    [sessaoLigada, sessaoParada],
  ]);
  await pool.query("delete from public.organizations where id = any($1)", [
    [orgConfirmacao, orgOutra],
  ]);
  await pool.end();
});

async function numeroDaRota(request: APIRequestContext): Promise<string | null> {
  const r = await request.get("/api/v1/parceiro/celular", {
    headers: { authorization: `Bearer ${chave}` },
  });
  expect(r.status()).toBe(200);
  return ((await r.json()) as { data: { numero_de_confirmacao: string | null } }).data
    .numero_de_confirmacao;
}

test("C1 recurso desligado: a tela avisa e aponta Sistema; a rota responde null", async ({
  page,
  request,
}) => {
  await loginComoDono(page, lerCreds());
  await page.goto("/admin/cobranca?aba=outro-sistema");
  await expect(page.getByTestId("confirmacao-por-mensagem")).toBeVisible();
  await expect(page.getByTestId("confirmacao-modulo-desligado")).toBeVisible();
  expect(await numeroDaRota(request)).toBeNull();
  await page
    .getByTestId("confirmacao-por-mensagem")
    .screenshot({ path: `${EVIDENCIA}/1-recurso-desligado.png` });
});

test("C2 (259) escolher número e frase: grava, audita e a rota passa a responder o número", async ({
  page,
  request,
}) => {
  const ligar = await db
    .from("platform_config")
    .upsert(
      {
        chave: "MODULO_CONFIRMACAO_POR_MENSAGEM",
        valor: "ligado",
        eh_segredo: false,
        semeado_do_env: false,
      },
      { onConflict: "chave" },
    );
  if (ligar.error) throw ligar.error;

  await loginComoDono(page, lerCreds());
  await page.goto("/admin/cobranca?aba=outro-sistema");
  const card = page.getByTestId("confirmacao-por-mensagem");
  await expect(card).toBeVisible();
  await expect(page.getByTestId("confirmacao-modulo-desligado")).toHaveCount(0);

  // Agrupado por organização, com o estado de cada sessão.
  const seletor = page.getByTestId("confirmacao-numero");
  await expect(seletor.locator("optgroup[label='Confirmação de cadastro E2E'] option")).toHaveText([
    `+${NUMERO} (conectado)`,
  ]);
  await expect(seletor.locator("optgroup[label='Outra Empresa E2E'] option")).toHaveText([
    "+5511900002222 (parado)",
  ]);

  await seletor.selectOption(sessaoLigada);
  await expect(page.getByTestId("confirmacao-estado-da-sessao")).toHaveText(
    "Estado da sessão: conectado",
  );
  await page.getByTestId("confirmacao-frase").fill(FRASE);
  await page.getByTestId("confirmacao-salvar").click();
  await expect(page.getByText("Confirmação salva.")).toBeVisible();
  await card.screenshot({ path: `${EVIDENCIA}/2-numero-e-frase-salvos.png` });
  await page.screenshot({ path: `${EVIDENCIA}/2b-aba-outro-sistema-inteira.png`, fullPage: true });

  const { rows } = await pool.query<{ valor: string }>(
    "select valor from public.platform_config where chave = 'CONFIRMACAO_POR_MENSAGEM'",
  );
  expect(JSON.parse(rows[0]!.valor)).toEqual({
    organization_id: orgConfirmacao,
    channel_session_id: sessaoLigada,
    frase: FRASE,
  });

  const { rows: auditoria } = await pool.query<{ metadata: Record<string, unknown> }>(
    `select metadata from public.api_audit_log
      where action = 'platform.numero_de_confirmacao_alterado' and metadata->>'channel_session_id' = $1`,
    [sessaoLigada],
  );
  expect(auditoria).toHaveLength(1);
  expect(auditoria[0]!.metadata).toMatchObject({
    organization_id: orgConfirmacao,
    numero_mudou: true,
    frase_mudou: true,
  });
  expect(JSON.stringify(auditoria[0]!.metadata)).not.toContain(NUMERO);

  expect(await numeroDaRota(request)).toBe(`+${NUMERO}`);

  // Recarregar mostra o que está gravado.
  await page.reload();
  await expect(page.getByTestId("confirmacao-numero")).toHaveValue(sessaoLigada);
  await expect(page.getByTestId("confirmacao-frase")).toHaveValue(FRASE);
});

test("C3 sessão parada: a tela mostra o estado e a rota responde null", async ({
  page,
  request,
}) => {
  await loginComoDono(page, lerCreds());
  await page.goto("/admin/cobranca?aba=outro-sistema");
  await page.getByTestId("confirmacao-numero").selectOption(sessaoParada);
  await expect(page.getByTestId("confirmacao-estado-da-sessao")).toContainText("parado");
  await expect(page.getByTestId("confirmacao-estado-da-sessao")).toContainText(
    "não há número de confirmação",
  );
  await page.getByTestId("confirmacao-salvar").click();
  await expect(page.getByText("Confirmação salva.")).toBeVisible();
  await page
    .getByTestId("confirmacao-por-mensagem")
    .screenshot({ path: `${EVIDENCIA}/3-sessao-parada.png` });
  expect(await numeroDaRota(request)).toBeNull();
});
