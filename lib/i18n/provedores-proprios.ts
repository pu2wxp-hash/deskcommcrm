/**
 * Textos dos PROVEDORES DE ENTRADA PRÓPRIOS (F3): a tela de admin
 * `/admin/entrar-com-outro-sistema`, as recusas das actions, os botões e as
 * mensagens de `/login`, e Perfil › Contas conectadas. Módulo próprio, espalhado
 * no dicionário, para não mexer no `dicionario.ts` além de uma linha (o molde de
 * `atalhos-externos.ts`). O NOME de cada provedor é dado, não texto da
 * interface: nunca passa por aqui.
 */
export const TEXTOS_PROVEDORES_PROPRIOS = {
  // ── /admin/entrar-com-outro-sistema ───────────────────────────────────────
  "Entrar com outro sistema": { es: "Entrar con otro sistema" },
  'Cadastre aqui outro sistema que já tem as contas das pessoas (um provedor OpenID Connect). A tela de entrar passa a mostrar "Entrar com" e o nome que você der. Quem já tem conta neste CRM liga a dela em Perfil › Contas conectadas.': {
    es: 'Registra aquí otro sistema que ya tiene las cuentas de las personas (un proveedor OpenID Connect). La pantalla de inicio de sesión pasa a mostrar "Entrar con" y el nombre que le des. Quien ya tiene cuenta en este CRM vincula la suya en Perfil › Cuentas conectadas.',
  },
  "Endereço de volta": { es: "Dirección de retorno" },
  "Cadastre exatamente este endereço no outro sistema, ao criar o cliente que vai entrar aqui.": {
    es: "Registra exactamente esta dirección en el otro sistema, al crear el cliente que va a entrar aquí.",
  },
  "Provedores cadastrados": { es: "Proveedores registrados" },
  "Não foi possível ler a lista no servidor de login agora. Recarregue a página em instantes.": {
    es: "No se pudo leer la lista en el servidor de inicio de sesión ahora. Recarga la página en unos instantes.",
  },
  "Nenhum provedor. A tela de entrar mostra só senha e Google.": {
    es: "Ningún proveedor. La pantalla de inicio de sesión muestra solo contraseña y Google.",
  },
  "Nome no botão": { es: "Nombre en el botón" },
  "custom: seguido de 2 a 40 letras minúsculas, números ou hífen. Não muda depois.": {
    es: "custom: seguido de 2 a 40 letras minúsculas, números o guion. No cambia después.",
  },
  "Emissor (https://)": { es: "Emisor (https://)" },
  "ID do cliente": { es: "ID del cliente" },
  "Segredo do cliente": { es: "Secreto del cliente" },
  "Fica guardado no servidor de login e nunca volta a aparecer nesta tela.": {
    es: "Queda guardado en el servidor de inicio de sesión y nunca vuelve a aparecer en esta pantalla.",
  },
  "Remover este provedor?": { es: "¿Quitar este proveedor?" },
  "O botão some da tela de entrar na hora. Quem entrava só por ele precisa entrar com senha ou Google. Sessões já abertas continuam até sair.": {
    es: "El botón desaparece de la pantalla de inicio de sesión al instante. Quien entraba solo por él tiene que entrar con contraseña o Google. Las sesiones ya abiertas siguen hasta cerrar sesión.",
  },
  "Provedor cadastrado.": { es: "Proveedor registrado." },
  "Provedor removido.": { es: "Proveedor quitado." },
  "Confira os campos marcados.": { es: "Revisa los campos marcados." },
  // ── recusas das actions de admin ──────────────────────────────────────────
  "Dê um nome de 2 a 40 caracteres.": { es: "Pon un nombre de 2 a 40 caracteres." },
  "O nome tem caractere que não aparece na tela.": { es: "El nombre tiene un carácter que no aparece en pantalla." },
  "Use custom: seguido de 2 a 40 letras minúsculas, números ou hífen.": {
    es: "Usa custom: seguido de 2 a 40 letras minúsculas, números o guion.",
  },
  "Use o endereço https:// público do outro sistema.": { es: "Usa la dirección https:// pública del otro sistema." },
  "Use o endereço https:// público do outro sistema (sem IP, sem localhost, sem rede interna).": {
    es: "Usa la dirección https:// pública del otro sistema (sin IP, sin localhost, sin red interna).",
  },
  "Cole o id do cliente.": { es: "Pega el id del cliente." },
  "O id do cliente é longo demais.": { es: "El id del cliente es demasiado largo." },
  "Cole o segredo.": { es: "Pega el secreto." },
  "O segredo é longo demais.": { es: "El secreto es demasiado largo." },
  "Já existe um provedor com este identificador.": { es: "Ya existe un proveedor con este identificador." },
  "O servidor de login não aceitou o provedor. Confira o endereço do outro sistema (ele precisa responder a descoberta OpenID), o id e o segredo.": {
    es: "El servidor de inicio de sesión no aceptó el proveedor. Revisa la dirección del otro sistema (tiene que responder el descubrimiento OpenID), el id y el secreto.",
  },
  "Não foi possível falar com o servidor de login agora. Tente de novo em instantes.": {
    es: "No se pudo hablar con el servidor de inicio de sesión ahora. Inténtalo de nuevo en unos instantes.",
  },
  "Este provedor já não existe. Recarregue a página.": { es: "Este proveedor ya no existe. Recarga la página." },
  "Gravado, mas não foi possível reler a lista. Recarregue a página.": {
    es: "Guardado, pero no se pudo volver a leer la lista. Recarga la página.",
  },
  "Provedor inválido.": { es: "Proveedor no válido." },
  "Saia do acompanhamento administrativo antes de mudar a entrada da instalação.": {
    es: "Sal del acompañamiento administrativo antes de cambiar el inicio de sesión de la instalación.",
  },
  // ── /login ────────────────────────────────────────────────────────────────
  "Entrar com": { es: "Entrar con" },
  "Abrindo": { es: "Abriendo" },
  "o outro sistema": { es: "el otro sistema" },
  "Não foi possível entrar com": { es: "No se pudo entrar con" },
  "Se você já tem conta no CRM com este e-mail, entre com a sua senha (ou Google) e conecte em Perfil › Contas conectadas. Administradores da plataforma entram só com senha.": {
    es: "Si ya tienes cuenta en el CRM con este correo, entra con tu contraseña (o Google) y conéctala en Perfil › Cuentas conectadas. Los administradores de la plataforma entran solo con contraseña.",
  },
  "está fora do ar agora. Entre com senha ou Google.": {
    es: "está fuera de línea ahora. Entra con contraseña o Google.",
  },
  "Volte ao sistema e clique de novo.": { es: "Vuelve al sistema y haz clic de nuevo." },
  "Entrada cancelada.": { es: "Inicio de sesión cancelado." },
  "Não foi possível concluir a entrada com": { es: "No se pudo completar el inicio de sesión con" },
  "Tente novamente — se acontecer de novo, entre com e-mail e senha.": {
    es: "Inténtalo de nuevo; si vuelve a pasar, entra con correo y contraseña.",
  },
  "agora. Tente novamente em instantes.": { es: "ahora. Inténtalo de nuevo en unos instantes." },
  // ── Perfil › Contas conectadas ────────────────────────────────────────────
  "Contas conectadas": { es: "Cuentas conectadas" },
  "As formas de entrar nesta conta.": { es: "Las formas de entrar en esta cuenta." },
  "E-mail e senha": { es: "Correo y contraseña" },
  "Conectar": { es: "Conectar" },
  "Desconectar": { es: "Desconectar" },
  "A instalação não permite conectar contas.": { es: "La instalación no permite conectar cuentas." },
  "Administradores da plataforma entram só com senha.": {
    es: "Los administradores de la plataforma entran solo con contraseña.",
  },
  "O outro sistema está fora do ar agora. Tente de novo em instantes.": {
    es: "El otro sistema está fuera de línea ahora. Inténtalo de nuevo en unos instantes.",
  },
  "Confirme a verificação em duas etapas nesta sessão antes de mudar as formas de entrar.": {
    es: "Confirma la verificación en dos pasos en esta sesión antes de cambiar las formas de entrar.",
  },
  "Saia do acompanhamento administrativo antes de mudar as formas de entrar.": {
    es: "Sal del acompañamiento administrativo antes de cambiar las formas de entrar.",
  },
  "Esta conta já está conectada.": { es: "Esta cuenta ya está conectada." },
  "Esta é a única forma de entrar na conta: conecte outra antes de desconectar.": {
    es: "Esta es la única forma de entrar en la cuenta: conecta otra antes de desconectar.",
  },
  "Não foi possível concluir agora. Tente de novo em instantes.": {
    es: "No se pudo completar ahora. Inténtalo de nuevo en unos instantes.",
  },
} as const;
