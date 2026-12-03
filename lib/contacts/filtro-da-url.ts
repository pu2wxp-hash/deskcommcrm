/**
 * O filtro inicial da lista de contatos lido da URL (`?tag=` e `?modo=`).
 *
 * Existe para que um atalho possa ABRIR a lista já filtrada — o "Ver
 * compradores" da Integrações › Bling leva a `/app/contacts?tag=mkt`, e o atalho
 * por marketplace a `?tag=mkt:ml`. Sem isso, o link chegaria na lista inteira.
 *
 *   - `?tag=` pode repetir (`?tag=a&tag=b`) ou vir separado por vírgula.
 *   - `?modo=` só vale `e` ou `ou`; qualquer outro valor é ignorado.
 *   - Teto: o mesmo do filtro (`MAXIMO_DE_ETIQUETAS_NO_FILTRO`).
 */
import {
  MAXIMO_DE_ETIQUETAS_NO_FILTRO,
  MODOS_DE_ETIQUETA,
  type ModoDeEtiqueta,
} from "@/lib/inbox/marcador-da-conversa";

export interface FiltroDaUrl {
  tags: string[];
  modo: ModoDeEtiqueta | undefined;
}

type Parametro = string | string[] | undefined;

export function filtroDaUrl(params: { tag?: Parametro; modo?: Parametro } | undefined): FiltroDaUrl {
  const brutos = params?.tag === undefined ? [] : Array.isArray(params.tag) ? params.tag : [params.tag];
  const tags: string[] = [];
  for (const b of brutos) {
    for (const parte of b.split(",")) {
      const t = parte.trim().toLowerCase().slice(0, 64);
      if (t && !tags.includes(t)) tags.push(t);
    }
  }
  const modoBruto = Array.isArray(params?.modo) ? params?.modo[0] : params?.modo;
  const modo = (MODOS_DE_ETIQUETA as readonly string[]).includes(modoBruto ?? "")
    ? (modoBruto as ModoDeEtiqueta)
    : undefined;
  return { tags: tags.slice(0, MAXIMO_DE_ETIQUETAS_NO_FILTRO), modo };
}
