/**
 * Textos da interface do botão "Aprenda aqui" e do painel de aulas
 * (`components/ajuda/AprendaAqui.tsx`, spec F6 E1). O texto das AULAS não
 * passa por aqui: é o do curso, em português (o painel avisa em outro idioma).
 */
export const TEXTOS_APRENDA_AQUI = {
  "Aprenda aqui": { es: "Aprende aquí", en: "Learn here" },
  "1 aula": { es: "1 clase", en: "1 lesson" },
  "{n} aulas": { es: "{n} clases", en: "{n} lessons" },
  "Não foi possível abrir as aulas agora.": {
    es: "No fue posible abrir las clases ahora.",
    en: "The lessons could not be opened right now.",
  },
  "Ainda não há aulas para esta tela.": {
    es: "Todavía no hay clases para esta pantalla.",
    en: "There are no lessons for this screen yet.",
  },
  "Aula {n} · 1 passo": { es: "Clase {n} · 1 paso", en: "Lesson {n} · 1 step" },
  "Aula {n} · {k} passos": { es: "Clase {n} · {k} pasos", en: "Lesson {n} · {k} steps" },
  "Todas as aulas desta tela": {
    es: "Todas las clases de esta pantalla",
    en: "All lessons for this screen",
  },
  "Aula {n} de {total}": { es: "Clase {n} de {total}", en: "Lesson {n} of {total}" },
  "Progresso nas aulas desta tela": {
    es: "Progreso en las clases de esta pantalla",
    en: "Progress through this screen's lessons",
  },
  "Esta lição ainda não tem tradução": {
    es: "Esta lección todavía no tiene traducción",
    en: "This lesson has not been translated yet",
  },
  "Parte desta lição pode exigir permissão de administrador": {
    es: "Parte de esta lección puede requerir permiso de administrador",
    en: "Part of this lesson may require administrator permission",
  },
  "Próxima aula: {titulo}": { es: "Próxima clase: {titulo}", en: "Next lesson: {titulo}" },
} as const;
