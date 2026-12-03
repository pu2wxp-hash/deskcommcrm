/**
 * Endereços e números fixos da integração com o Bling (MP1, D2, D7, D8).
 *
 * Os endereços foram medidos na documentação oficial em 03/12/2026 (OpenAPI
 * v3.0 e a página de autenticação). O critério 250 confirma em produção:
 * - autorização: `securitySchemes` da OpenAPI;
 * - token: o exemplo `curl` da página de autenticação;
 * - revogação: o exemplo `POST /oauth/revoke` com `Host: https://api.bling.com.br`.
 *
 * Nenhuma constante aqui é segredo. As credenciais do aplicativo entram pela
 * tela e ficam cifradas no banco (`bling_conexoes`).
 */
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { resolverBaseDeTeste } from "@/lib/cobranca/provedores/base-de-teste";

export const URL_OFICIAL_DA_API = "https://api.bling.com.br/Api/v3";
export const URL_OFICIAL_DE_AUTORIZACAO = "https://bling.com.br/Api/v3/oauth/authorize";
export const URL_OFICIAL_DO_TOKEN = "https://api.bling.com.br/Api/v3/oauth/token";
export const URL_OFICIAL_DE_REVOGACAO = "https://api.bling.com.br/oauth/revoke";

export interface EnderecosDoBling {
  api: string;
  autorizacao: string;
  token: string;
  revogacao: string;
}

let avisado = false;

/**
 * Os endereços em vigor. `BLING_API_BASE_URL_TESTE` só vale com ela E o app em
 * loopback (o molde é a base de teste da cobrança); numa VPS ela é ignorada,
 * com log, e valem os endereços oficiais.
 */
export function enderecosDoBling(): EnderecosDoBling {
  const bruto = env.BLING_API_BASE_URL_TESTE ?? "";
  const base = resolverBaseDeTeste(bruto, env.NEXT_PUBLIC_APP_URL ?? "");
  if (base === null) {
    if (bruto.trim() !== "" && !avisado) {
      avisado = true;
      logger.warn("bling.base_de_teste_ignorada", { motivo: "so_vale_em_loopback_com_o_app_em_loopback" });
    }
    return {
      api: URL_OFICIAL_DA_API,
      autorizacao: URL_OFICIAL_DE_AUTORIZACAO,
      token: URL_OFICIAL_DO_TOKEN,
      revogacao: URL_OFICIAL_DE_REVOGACAO,
    };
  }
  return {
    api: `${base}/Api/v3`,
    autorizacao: `${base}/Api/v3/oauth/authorize`,
    token: `${base}/Api/v3/oauth/token`,
    revogacao: `${base}/oauth/revoke`,
  };
}

/** Situações padrão do módulo de vendas (D7). Uma personalizada herda de uma destas. */
export const SITUACAO = {
  EM_ABERTO: 6,
  ATENDIDO: 9,
  CANCELADO: 12,
  EM_ANDAMENTO: 15,
  VENDA_AGENCIADA: 18,
  EM_DIGITACAO: 21,
  VERIFICADO: 24,
} as const;

/** Nome da situação personalizada "Em devolução" (id 834635 na conta medida). */
export const NOME_EM_DEVOLUCAO = "em devolucao";

/** Ritmo (D8): 2 por segundo, teto diário padrão de 50 mil. */
export const INTERVALO_MINIMO_MS = 500;
export const TETO_DIARIO_PADRAO = 50_000;
/** Tempo limite de cada chamada; o do `/oauth/token` é 10 s (D2). */
export const TEMPO_LIMITE_MS = 15_000;
export const TEMPO_LIMITE_TOKEN_MS = 10_000;
/** Aluguel da renovação (D2) e tetos do `/oauth/token`. */
export const ALUGUEL_DA_RENOVACAO_S = 30;
export const TETO_TOKEN_POR_CONEXAO_POR_MINUTO = 1;
export const TETO_TOKEN_DA_INSTALACAO_POR_MINUTO = 10;
/** Renova quando faltar menos que isto para o token de acesso vencer. */
export const RENOVAR_ANTES_MS = 10 * 60_000;
/** `invalid_grant` até 5 min depois de um estouro de tempo → "precisa reconectar". */
export const JANELA_DO_ESTOURO_MS = 5 * 60_000;

/** Orçamento do cron (D12) e aluguel de fase (orçamento + 30 s). */
export const ORCAMENTO_DO_CRON_MS = 45_000;
export const FOLGA_DO_ALUGUEL_S = 30;

/** Leitura (D8). */
export const LIMITE_DA_PAGINA = 100;
export const MESES_VAZIOS_PARA_PARAR = 24;
export const SOBREPOSICAO_DO_INCREMENTAL_MS = 60 * 60_000;
export const INTERVALO_DO_INCREMENTAL_MS = 60 * 60_000;
export const INTERVALO_DOS_SUMIDOS_MS = 6 * 60 * 60_000;
export const JANELA_DOS_SUMIDOS_DIAS = 90;
export const VALIDADE_DA_PASSADA_DOS_SUMIDOS_MS = 2 * 60 * 60_000;
export const LIMIAR_DOS_SUMIDOS = 0.02;
export const HORA_DO_RECALCULO = 3;
export const ENSAIO_PARADO_DIAS = 7;
export const FALHAS_PARA_AVISO = 3;
export const DIAS_NO_TETO_PARA_AVISO = 3;
/** 429 com `period = day`: testa 1 chamada por hora. */
export const TESTE_DEPOIS_DO_429_DIARIO_MS = 60 * 60_000;

/** "Levar ao funil" (D3). */
export const TETO_DO_ENVIO = 300;
export const ENVIOS_POR_CHAMADA = 50;

/** Funil MktPlaces (D3). */
export const SLUG_DO_FUNIL = "mktplaces";
export const FUSO = "America/Sao_Paulo";
