/**
 * Prefixos que a SUGESTÃO de etiquetas (`GET /api/v1/contact-tags`) não
 * oferece (MP1): as marcações automáticas dos compradores dos marketplaces
 * (`mkt:`) e do enriquecimento (`enr:`). São muitas por ficha e dominariam a
 * lista. O menu de filtro dos Contatos lê as `mkt:` de fonte própria
 * (`GET /api/v1/integrations/bling/marcacoes`).
 */
const PREFIXOS_FORA_DA_SUGESTAO = ["mkt:", "enr:"] as const;

export function sugestaoAceita(tag: string): boolean {
  return !PREFIXOS_FORA_DA_SUGESTAO.some((p) => tag.startsWith(p));
}
