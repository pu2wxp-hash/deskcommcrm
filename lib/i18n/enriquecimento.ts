/**
 * Textos do enriquecimento das empresas (MP1, D11/D12): avisos da Central e a
 * seção Empresas › Enriquecimento.
 */
export const TEXTOS_ENRIQUECIMENTO = {
  // ─── lib/crm-b2b/enriquecimento-avisos.ts e a Central ───
  "Aviso do enriquecimento das empresas": { es: "Aviso del enriquecimiento de empresas", en: "Company enrichment notice" },
  "Abrir Empresas": { es: "Abrir Empresas", en: "Open Companies" },
  "Abra Empresas › Enriquecimento para ver as filas, os tetos e o que fazer.": { es: "Abre Empresas › Enriquecimiento para ver las colas, los topes y qué hacer.", en: "Open Companies › Enrichment to see the queues, the caps and what to do." },
  "Enriquecimento: o teto mensal de buscas no Google Maps foi atingido": { es: "Enriquecimiento: se alcanzó el tope mensual de búsquedas en Google Maps", en: "Enrichment: the monthly Google Maps search cap was reached" },
  "As {n} buscas do mês no Google Maps foram usadas. A fila do Maps parou até o mês virar ou até alguém aumentar o teto em Empresas › Enriquecimento. A Receita e a leitura dos sites continuam.": { es: "Se usaron las {n} búsquedas del mes en Google Maps. La cola de Maps se detuvo hasta que cambie el mes o alguien aumente el tope en Empresas › Enriquecimiento. La Receita y la lectura de sitios siguen.", en: "The month's {n} Google Maps searches were used. The Maps queue stopped until the month turns or someone raises the cap in Companies › Enrichment. The Receita lookup and site reading continue." },
  "Enriquecimento: o teto mensal de detalhes no Google Maps foi atingido": { es: "Enriquecimiento: se alcanzó el tope mensual de detalles en Google Maps", en: "Enrichment: the monthly Google Maps details cap was reached" },
  "As {n} consultas de detalhes do mês no Google Maps foram usadas. A fila do Maps parou até o mês virar ou até alguém aumentar o teto em Empresas › Enriquecimento. A Receita e a leitura dos sites continuam.": { es: "Se usaron las {n} consultas de detalles del mes en Google Maps. La cola de Maps se detuvo hasta que cambie el mes o alguien aumente el tope en Empresas › Enriquecimiento. La Receita y la lectura de sitios siguen.", en: "The month's {n} Google Maps details lookups were used. The Maps queue stopped until the month turns or someone raises the cap in Companies › Enrichment. The Receita lookup and site reading continue." },
  "Enriquecimento: a fila da Receita parou por 1 hora": { es: "Enriquecimiento: la cola de la Receita se detuvo por 1 hora", en: "Enrichment: the Receita queue paused for 1 hour" },
  "A consulta de CNPJ recusou 5 pedidos seguidos e a fila da Receita foi pausada até {n}. Nada se perdeu: as empresas continuam na fila e a consulta volta sozinha.": { es: "La consulta de CNPJ rechazó 5 pedidos seguidos y la cola de la Receita se pausó hasta {n}. No se perdió nada: las empresas siguen en la cola y la consulta vuelve sola.", en: "The CNPJ lookup refused 5 requests in a row and the Receita queue was paused until {n}. Nothing was lost: the companies stay in the queue and the lookup resumes on its own." },
} as const;
