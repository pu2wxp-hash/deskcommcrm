/**
 * Textos da CONSULTA DE ASSINATURAS POR OUTRO SISTEMA (F4 §5.2): a aba
 * Cobrança › Outro sistema e as recusas das actions dela. Módulo próprio,
 * espalhado no dicionário com uma linha (o molde de `provedores-proprios.ts`).
 * Textos que já existem no dicionário (Cancelar, Situação, Desligar…) não se
 * repetem aqui.
 */
export const TEXTOS_CONSULTA_DE_ASSINATURAS = {
  "Outro sistema": { es: "Otro sistema" },
  "Outro sistema que vende junto com este CRM pode consultar, com uma chave desta instalação, o plano e a situação de pagamento de cada empresa. A consulta só lê: nada aqui muda a cobrança.": {
    es: "Otro sistema que se vende junto con este CRM puede consultar, con una clave de esta instalación, el plan y la situación de pago de cada empresa. La consulta solo lee: nada aquí cambia el cobro.",
  },
  "Ligada.": { es: "Activada." },
  "Desligada: a consulta recusa qualquer chave.": { es: "Desactivada: la consulta rechaza cualquier clave." },
  "Nenhuma chave gerada.": { es: "Ninguna clave generada." },
  "Última consulta recebida:": { es: "Última consulta recibida:" },
  "empresa(s)": { es: "empresa(s)" },
  "Nenhuma consulta recebida ainda.": { es: "Todavía no se recibió ninguna consulta." },
  "Endereço da consulta:": { es: "Dirección de la consulta:" },
  "Provedor do pacote": { es: "Proveedor del paquete" },
  "O provedor de entrada pelo qual as pessoas do outro sistema entram aqui. É ele que diz quem é o dono de cada empresa lá. Sem provedor, nenhuma empresa sai na consulta do que mudou.": {
    es: "El proveedor de inicio de sesión por el que las personas del otro sistema entran aquí. Es él quien dice quién es el dueño de cada empresa allí. Sin proveedor, ninguna empresa sale en la consulta de lo que cambió.",
  },
  "Não foi possível ler os provedores no servidor de login agora.": {
    es: "No se pudieron leer los proveedores en el servidor de inicio de sesión ahora.",
  },
  "Nenhum provedor de entrada cadastrado. Cadastre em Entrar com outro sistema.": {
    es: "Ningún proveedor de inicio de sesión registrado. Regístralo en Entrar con otro sistema.",
  },
  "Provedor": { es: "Proveedor" },
  "Escolha": { es: "Elige" },
  "Salvar provedor": { es: "Guardar proveedor" },
  "Provedor salvo.": { es: "Proveedor guardado." },
  "Chave": { es: "Clave" },
  "Gerar uma chave nova invalida a anterior. Ela aparece uma vez só: copie e cole no outro sistema.": {
    es: "Generar una clave nueva invalida la anterior. Aparece una sola vez: cópiala y pégala en el otro sistema.",
  },
  "Copie agora: esta chave não aparece de novo.": { es: "Cópiala ahora: esta clave no vuelve a aparecer." },
  "Gerar chave": { es: "Generar clave" },
  "Gerar chave nova": { es: "Generar clave nueva" },
  "Chave gerada.": { es: "Clave generada." },
  "Desligar a consulta?": { es: "¿Desactivar la consulta?" },
  "O outro sistema para de receber as respostas na hora e mantém o último estado que viu. Para religar, gere uma chave nova.": {
    es: "El otro sistema deja de recibir las respuestas en el acto y mantiene el último estado que vio. Para volver a activarla, genera una clave nueva.",
  },
  "Consulta desligada.": { es: "Consulta desactivada." },
  // ── recusas das actions ────────────────────────────────────────────────────
  "Saia do acompanhamento administrativo antes de mudar a cobrança da instalação.": {
    es: "Sal del acompañamiento administrativo antes de cambiar el cobro de la instalación.",
  },
  "Ligue a cobrança da instalação antes.": { es: "Activa primero el cobro de la instalación." },
  "Escolha um provedor da lista.": { es: "Elige un proveedor de la lista." },
  "Não foi possível gravar. Tente de novo em instantes.": { es: "No se pudo guardar. Inténtalo de nuevo en unos instantes." },
} as const;
