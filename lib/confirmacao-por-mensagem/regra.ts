/**
 * CONFIRMAÇÃO DE TELEFONE POR MENSAGEM RECEBIDA — a regra pura.
 *
 * Um sistema integrado pela chave da instalação (a mesma da consulta de
 * assinaturas, `lib/cobranca/consulta-de-assinaturas.ts`) prova o celular de quem
 * se cadastra nele assim: mostra à pessoa uma frase com um código e pede que ela a
 * mande, do próprio WhatsApp, para um número conectado a esta instalação. O número
 * confirmado é o do REMETENTE daquela mensagem — nunca o da ficha do contato.
 *
 * Aqui mora só o que não toca banco nem rede: reconhecer o código no texto e ler o
 * número do remetente a partir do próprio evento. O desvio que usa isto está em
 * `./desvio.ts`; a conferência que o sistema integrado chama, em `./conferencia.ts`.
 *
 * A frase vem da configuração (Cobrança › Outro sistema), nunca do código: é ela
 * que carrega o nome do produto de quem integra, e o código do CRM não leva marca.
 */
import { canonicalPhoneBR } from "@/lib/channels/phone-variants";

/** Os caracteres do código: sem 0/O, 1/I/L, para ninguém ler um pelo outro. */
export const ALFABETO_DO_CODIGO = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const TAMANHO_DO_CODIGO = 8;
/** O token como o sistema integrado o pergunta: os 8 caracteres, sem hífen. */
export const FORMATO_DO_TOKEN = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/;
/** A frase de confirmação: até 80 caracteres (configuração). */
export const TAMANHO_MAXIMO_DA_FRASE = 80;
/** A chave da anotação em `messages.metadata`. */
export const CHAVE_DA_ANOTACAO = "confirmacao_por_mensagem";

/** Teto de leitura do texto: uma mensagem gigante não vira trabalho gigante. */
const TETO_DO_TEXTO = 4_000;

/**
 * NFD, sem acentos, maiúsculas, só `[A-Z0-9]`. É a mesma régua para o texto e para
 * a frase, e é por isso que "confirmar meu cadastro" com acento, minúsculas, espaço
 * a mais ou o hífen do código casam com a frase configurada.
 */
export function normalizar(texto: string): string {
  return texto
    .slice(0, TETO_DO_TEXTO)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

/**
 * O token da mensagem, ou `null`.
 *
 * Vale só quando o texto normalizado contém a frase normalizada e os 8 caracteres
 * SEGUINTES a ela são todos do alfabeto. O que vem antes e depois é ignorado. Se a
 * frase aparece mais de uma vez, a primeira ocorrência seguida de um código válido
 * vence. Frase vazia (depois de normalizada) nunca reconhece nada.
 */
export function tokenDaMensagem(texto: string | null | undefined, frase: string): string | null {
  if (!texto) return null;
  const alvo = normalizar(frase);
  if (alvo.length === 0) return null;
  const corpo = normalizar(texto);
  let inicio = corpo.indexOf(alvo);
  while (inicio !== -1) {
    const candidato = corpo.slice(inicio + alvo.length, inicio + alvo.length + TAMANHO_DO_CODIGO);
    if (FORMATO_DO_TOKEN.test(candidato)) return candidato;
    inicio = corpo.indexOf(alvo, inicio + 1);
  }
  return null;
}

/** Quem mandou, como o próprio evento do canal diz. */
export interface RemetenteDoEvento {
  /** O `chatId` do evento (`…@c.us`, `…@s.whatsapp.net` ou `…@lid`). */
  jid: string;
  /** O número que o evento traz junto de um remetente `@lid` (`telefoneAlternativoDe`). */
  telefoneDoEvento: string | null;
  /** `contextInfo.isForwarded` do evento. */
  encaminhada: boolean;
}

/**
 * O número do remetente em E.164 com o nono dígito, ou `null` (ilegível).
 *
 * Só do evento, nunca da ficha: a ficha pode ter sido editada, importada de outro
 * sistema ou ter um telefone extra, e nada disso é quem mandou a mensagem. Para
 * `@lid` sem número no evento, `null` — resolver o `@lid` pela rede seria uma
 * chamada externa dentro da ingestão.
 *
 * ⚠️ `endsWith`/`indexOf` e não regex com âncora no fim: o valor vem de fora
 * (mesma cautela de `telefoneDoJid` em `lib/waha/ingest.ts`).
 */
export function numeroDoRemetente(remetente: RemetenteDoEvento): string | null {
  const jid = remetente.jid;
  if (jid.length > 128) return null;
  if (jid.endsWith("@c.us") || jid.endsWith("@s.whatsapp.net")) {
    return comoTelefone(jid.slice(0, jid.indexOf("@")));
  }
  if (jid.endsWith("@lid")) {
    return remetente.telefoneDoEvento ? comoTelefone(remetente.telefoneDoEvento) : null;
  }
  return null;
}

function comoTelefone(bruto: string): string | null {
  const digitos = bruto.replace(/^\+/, "");
  if (!/^\d{8,15}$/.test(digitos)) return null;
  return canonicalPhoneBR(`+${digitos}`);
}
