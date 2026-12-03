/**
 * As fichas que vieram do Bling e ainda não conversaram ficam fora de três
 * consumidores do núcleo (MP1, D9): a fila de fotos (`contact-avatars`), a
 * audiência das campanhas e a varredura de duplicados. Milhares de compradores
 * importados ocupariam o teto de cada um sem que ninguém tivesse falado com
 * eles — e a campanha mandaria mensagem para quem nunca pediu.
 *
 * "Sem conversa" é medido por `contacts.last_activity_at` nulo: toda mensagem
 * de conversa o carimba (`fn_mark_conversation_message`), e a materialização do
 * Bling não o toca. Atividade de negócio também o carimba, então quem foi
 * levado ao funil por uma pessoa deixa de ser excluído — ato humano, de
 * propósito.
 *
 * É um FILTRO de consulta (PostgREST), não um laço: a exclusão acontece antes
 * do `limit`, e a fila de fotos não trava em fichas que nunca terão foto.
 */
export const ORIGEM_BLING = "bling";

/** Termos do `or` que MANTÊM a ficha: não é do Bling, ou já conversou. */
export const TERMOS_FORA_BLING_SEM_CONVERSA = `source.is.null,source.neq.${ORIGEM_BLING},last_activity_at.not.is.null`;

/** A mesma regra em memória, para quem já tem a linha. */
export function blingSemConversa(c: { source?: string | null; last_activity_at?: string | null }): boolean {
  return c.source === ORIGEM_BLING && !c.last_activity_at;
}
