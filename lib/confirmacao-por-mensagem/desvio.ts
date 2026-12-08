/**
 * O DESVIO DA ENTRADA da confirmação por mensagem (`DESVIOS_DA_ENTRADA`).
 *
 * Assume a mensagem (`tratado: true`) só quando TUDO vale:
 *   1. veio da sessão e da organização escolhidas em Cobrança › Outro sistema;
 *   2. o canal disse quem mandou (`remetente` — só o WAHA preenche) e não é
 *      encaminhada;
 *   3. o texto normalizado contém a frase configurada seguida de 8 caracteres do
 *      alfabeto do código (`tokenDaMensagem`).
 * Grupo e `fromMe` nem chegam aqui: a ingestão os tira antes.
 *
 * Assumida, a mensagem ganha em `messages.metadata` a anotação `{ token, numero }`
 * — o número do REMETENTE pelo evento, ou `null` quando ilegível — e a conversa
 * volta a ficar encerrada pelo mesmo caminho da nota da pesquisa de satisfação,
 * quando esta foi a única mensagem do episódio. Nada é enviado de volta.
 *
 * Contrato: NUNCA lança. Qualquer falha → `tratado: false` e log; a mensagem segue
 * o caminho de sempre (o sistema integrado não acha o código e a pessoa reenvia).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  devolverAoEncerramentoDepoisDaNota,
  type EpisodioParaReencerrar,
  type QuemReencerra,
} from "@/lib/channels/pos-entrada";
import { logger } from "@/lib/logger";
import type { MensagemDeEntrada } from "@/lib/modulos/desvios-da-entrada";

import { lerConfiguracaoDaConfirmacao, type ConfiguracaoDaConfirmacao } from "./configuracao";
import { CHAVE_DA_ANOTACAO, numeroDoRemetente, tokenDaMensagem } from "./regra";

export const REENCERRA_A_CONFIRMACAO: QuemReencerra = {
  motivo: "confirmacao_de_telefone_por_mensagem",
  ator: "confirmacao-por-mensagem",
  prefixoDoRequestId: "confirmacao-por-mensagem",
};

export interface Anotacao {
  token: string;
  numero: string | null;
}

export interface PortasDoDesvio {
  lerConfiguracao(): Promise<ConfiguracaoDaConfirmacao | null>;
  /** `true` quando a anotação está gravada (por esta chamada ou por uma anterior). */
  anotar(organizationId: string, messageId: string, anotacao: Anotacao): Promise<boolean>;
  reencerrar(episodio: EpisodioParaReencerrar): Promise<boolean>;
}

/** Quantas vezes a escrita condicional tenta de novo quando outro escritor mexeu no `metadata`. */
const TENTATIVAS_DA_ANOTACAO = 3;

export function portasDoDesvio(admin: SupabaseClient): PortasDoDesvio {
  return {
    lerConfiguracao: () => lerConfiguracaoDaConfirmacao(admin),
    anotar: (organizationId, messageId, anotacao) =>
      anotarNaMensagem(admin, organizationId, messageId, anotacao),
    reencerrar: (episodio) =>
      devolverAoEncerramentoDepoisDaNota(admin, episodio, REENCERRA_A_CONFIRMACAO),
  };
}

export async function atenderConfirmacaoPorMensagem(
  admin: SupabaseClient,
  mensagem: MensagemDeEntrada,
  portas: PortasDoDesvio = portasDoDesvio(admin),
): Promise<{ tratado: boolean; motivo: string }> {
  try {
    const { remetente, channelSessionId, messageId } = mensagem;
    if (!remetente || !channelSessionId) return { tratado: false, motivo: "canal_sem_remetente" };
    if (!messageId) return { tratado: false, motivo: "mensagem_sem_id" };
    if (remetente.encaminhada) return { tratado: false, motivo: "encaminhada" };

    const config = await portas.lerConfiguracao();
    if (!config) return { tratado: false, motivo: "nao_configurada" };
    if (
      config.organizationId !== mensagem.organizationId ||
      config.channelSessionId !== channelSessionId
    ) {
      return { tratado: false, motivo: "outra_sessao" };
    }

    const token = tokenDaMensagem(mensagem.texto, config.frase);
    if (!token) return { tratado: false, motivo: "sem_codigo" };

    const anotacao: Anotacao = { token, numero: numeroDoRemetente(remetente) };
    if (!(await portas.anotar(mensagem.organizationId, messageId, anotacao))) {
      // Sem a anotação, o sistema integrado nunca acharia o código: melhor a
      // mensagem seguir o caminho de sempre do que sumir sem rastro.
      logger.warn(
        "[confirmacao-por-mensagem] a anotação não foi gravada (a mensagem segue o caminho de sempre)",
        {
          organization_id: mensagem.organizationId,
          conversation_id: mensagem.conversationId,
        },
      );
      return { tratado: false, motivo: "anotacao_falhou" };
    }

    await portas.reencerrar({
      organizationId: mensagem.organizationId,
      conversationId: mensagem.conversationId,
      contactId: mensagem.contactId,
      messageId,
    });
    return {
      tratado: true,
      motivo: anotacao.numero ? "codigo_anotado" : "codigo_anotado_numero_ilegivel",
    };
  } catch (err) {
    logger.error(
      "[confirmacao-por-mensagem] o desvio falhou (a mensagem segue o caminho de sempre)",
      {
        organization_id: mensagem.organizationId,
        conversation_id: mensagem.conversationId,
        detail: err instanceof Error ? err.message.slice(0, 160) : "desconhecido",
      },
    );
    return { tratado: false, motivo: "erro" };
  }
}

/**
 * Grava a anotação na própria mensagem sem apagar o que outro escritor pôs no
 * `metadata`, e sem migration.
 *
 * O UPDATE só casa se a chave ainda não existe E o `metadata` é exatamente o que
 * foi lido (`.is(...)` + `.eq("metadata", lido)`, avaliados sob o lock da linha na
 * mesma instrução — o mesmo molde de `tomaPosse` em `lib/atendimento/menu/portas.ts`).
 * É o equivalente da mescla `metadata || jsonb_build_object(...) where not (metadata ? chave)`:
 * quem escreveu no meio faz o UPDATE não casar, e a escrita tenta de novo a partir
 * da leitura nova. Chave já presente = já anotada (reentrega): conta como gravada.
 */
async function anotarNaMensagem(
  admin: SupabaseClient,
  organizationId: string,
  messageId: string,
  anotacao: Anotacao,
): Promise<boolean> {
  for (let tentativa = 0; tentativa < TENTATIVAS_DA_ANOTACAO; tentativa++) {
    const { data: linha, error: erroDeLeitura } = await admin
      .from("messages")
      .select("metadata")
      .eq("organization_id", organizationId)
      .eq("id", messageId)
      .maybeSingle();
    if (erroDeLeitura || !linha) return false;
    const lido = ((linha as { metadata: Record<string, unknown> | null }).metadata ?? {}) as Record<
      string,
      unknown
    >;
    if (CHAVE_DA_ANOTACAO in lido) return true;

    const { data: gravadas, error: erroDeEscrita } = await admin
      .from("messages")
      .update({ metadata: { ...lido, [CHAVE_DA_ANOTACAO]: anotacao } })
      .eq("organization_id", organizationId)
      .eq("id", messageId)
      .is(`metadata->${CHAVE_DA_ANOTACAO}`, null)
      .eq("metadata", JSON.stringify(lido))
      .select("id");
    if (erroDeEscrita) return false;
    if (Array.isArray(gravadas) && gravadas.length > 0) return true;
  }
  return false;
}
