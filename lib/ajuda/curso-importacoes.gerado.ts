// ARQUIVO GERADO por `pnpm ajuda:gerar` (lib/ajuda/gerar-indice.ts). Não edite à mão:
// o teste lib/ajuda/indice-gerado.test.ts reprova quando ele difere do disco.
//
// Só do servidor: importa o texto inteiro do curso. O navegador usa `aulas-por-tela.gerado.ts`.

import m00 from "@/curso/licoes/agenda.json";
import m01 from "@/curso/licoes/agentes.json";
import m02 from "@/curso/licoes/alertas-da-ia.json";
import m03 from "@/curso/licoes/api-tokens.json";
import m04 from "@/curso/licoes/app-no-celular.json";
import m05 from "@/curso/licoes/atividades.json";
import m06 from "@/curso/licoes/atualizacao.json";
import m07 from "@/curso/licoes/automacoes.json";
import m08 from "@/curso/licoes/aviso-de-agendamento.json";
import m09 from "@/curso/licoes/aviso-no-whatsapp.json";
import m10 from "@/curso/licoes/campanhas.json";
import m11 from "@/curso/licoes/casos.json";
import m12 from "@/curso/licoes/chamadas.json";
import m13 from "@/curso/licoes/comandas.json";
import m14 from "@/curso/licoes/conexoes.json";
import m15 from "@/curso/licoes/conhecimento.json";
import m16 from "@/curso/licoes/contatos.json";
import m17 from "@/curso/licoes/conversoes.json";
import m18 from "@/curso/licoes/credenciais.json";
import m19 from "@/curso/licoes/dados-externos.json";
import m20 from "@/curso/licoes/desempenho.json";
import m21 from "@/curso/licoes/distribuicao-de-atendimento.json";
import m22 from "@/curso/licoes/empresas.json";
import m23 from "@/curso/licoes/equipe.json";
import m24 from "@/curso/licoes/etapas-do-funil.json";
import m25 from "@/curso/licoes/execucoes.json";
import m26 from "@/curso/licoes/extensoes.json";
import m27 from "@/curso/licoes/financeiro.json";
import m28 from "@/curso/licoes/fluxos-de-atendimento.json";
import m29 from "@/curso/licoes/follow-ups.json";
import m30 from "@/curso/licoes/funis.json";
import m31 from "@/curso/licoes/importacoes.json";
import m32 from "@/curso/licoes/inbox.json";
import m33 from "@/curso/licoes/lgpd.json";
import m34 from "@/curso/licoes/marca.json";
import m35 from "@/curso/licoes/memoria.json";
import m36 from "@/curso/licoes/meta-ads-conexao.json";
import m37 from "@/curso/licoes/meta-ads.json";
import m38 from "@/curso/licoes/meta-de-vendas.json";
import m39 from "@/curso/licoes/modelos-de-proposta.json";
import m40 from "@/curso/licoes/notificacoes.json";
import m41 from "@/curso/licoes/organizacao.json";
import m42 from "@/curso/licoes/perfil.json";
import m43 from "@/curso/licoes/pessoas.json";
import m44 from "@/curso/licoes/plano-e-cobranca.json";
import m45 from "@/curso/licoes/planos-de-tarefa.json";
import m46 from "@/curso/licoes/produtos.json";
import m47 from "@/curso/licoes/propostas-da-ia.json";
import m48 from "@/curso/licoes/propostas-do-crm.json";
import m49 from "@/curso/licoes/propostas.json";
import m50 from "@/curso/licoes/prospeccao.json";
import m51 from "@/curso/licoes/provedores.json";
import m52 from "@/curso/licoes/radar.json";
import m53 from "@/curso/licoes/recursos-opcionais.json";
import m54 from "@/curso/licoes/respostas-rapidas.json";
import m55 from "@/curso/licoes/roteadores.json";
import m56 from "@/curso/licoes/seguranca.json";
import m57 from "@/curso/licoes/servidor-mcp-externo.json";
import m58 from "@/curso/licoes/skills.json";
import m59 from "@/curso/licoes/tags.json";
import m60 from "@/curso/licoes/tarefas.json";
import m61 from "@/curso/licoes/tipos-de-agendamento.json";
import m62 from "@/curso/licoes/trunk-sip.json";
import m63 from "@/curso/licoes/uso-e-orcamento.json";
import m64 from "@/curso/licoes/webhooks.json";

/** Os módulos do curso com tela em `/app`, como estão no JSON (validados por `lib/ajuda/curso.ts`). */
export const MODULOS_DO_CURSO: readonly unknown[] = [
  m00,
  m01,
  m02,
  m03,
  m04,
  m05,
  m06,
  m07,
  m08,
  m09,
  m10,
  m11,
  m12,
  m13,
  m14,
  m15,
  m16,
  m17,
  m18,
  m19,
  m20,
  m21,
  m22,
  m23,
  m24,
  m25,
  m26,
  m27,
  m28,
  m29,
  m30,
  m31,
  m32,
  m33,
  m34,
  m35,
  m36,
  m37,
  m38,
  m39,
  m40,
  m41,
  m42,
  m43,
  m44,
  m45,
  m46,
  m47,
  m48,
  m49,
  m50,
  m51,
  m52,
  m53,
  m54,
  m55,
  m56,
  m57,
  m58,
  m59,
  m60,
  m61,
  m62,
  m63,
  m64,
];

/** As telas de `app/app/**` (pastas com `page.tsx`), com os segmentos dinâmicos pelo nome da pasta. */
export const ROTAS_DO_APP: readonly string[] = [
  "/app",
  "/app/activities",
  "/app/ads/google",
  "/app/ads/meta",
  "/app/agenda",
  "/app/agenda/avisos",
  "/app/agenda/lista-de-espera",
  "/app/ai",
  "/app/ai/agents",
  "/app/ai/agents/[id]",
  "/app/ai/agents/new",
  "/app/ai/atendimento",
  "/app/ai/atendimento/[id]",
  "/app/ai/cases",
  "/app/ai/cases/avisos",
  "/app/ai/credentials",
  "/app/ai/evolution",
  "/app/ai/followups",
  "/app/ai/followups/[id]",
  "/app/ai/followups/enrollments/[id]",
  "/app/ai/inbox",
  "/app/ai/knowledge/sources",
  "/app/ai/knowledge/sources/[id]",
  "/app/ai/memory",
  "/app/ai/proposals",
  "/app/ai/providers",
  "/app/ai/routers",
  "/app/ai/routers/[id]",
  "/app/ai/runs",
  "/app/ai/skills",
  "/app/ai/usage",
  "/app/ajuda",
  "/app/analise",
  "/app/audit",
  "/app/cadencias",
  "/app/cadencias/[id]",
  "/app/calls",
  "/app/campaigns",
  "/app/campaigns/[id]",
  "/app/campaigns/[id]/edit",
  "/app/campaigns/new",
  "/app/campaigns/settings",
  "/app/cold-call",
  "/app/comandas",
  "/app/companies",
  "/app/companies/[id]",
  "/app/connections",
  "/app/contacts",
  "/app/contacts/[id]",
  "/app/crm",
  "/app/extensions",
  "/app/extensions/[id]",
  "/app/faturamento",
  "/app/honorarios",
  "/app/imports",
  "/app/imports/[id]",
  "/app/inbox",
  "/app/inbox/[id]",
  "/app/integracao-dados",
  "/app/integracao-dados/[id]",
  "/app/integrations/amigo",
  "/app/integrations/bling",
  "/app/integrations/nuvemshop",
  "/app/kanban",
  "/app/leads/[id]",
  "/app/leads/[id]/pagina",
  "/app/lgpd/requests",
  "/app/lgpd/requests/[id]",
  "/app/m/[modulo]",
  "/app/metrics",
  "/app/operacao",
  "/app/operacao/relatorios",
  "/app/operacao/relatorios/[dia]",
  "/app/ouvidoria",
  "/app/ouvidoria/[id]",
  "/app/painel",
  "/app/people",
  "/app/people/[id]",
  "/app/pipelines/[id]",
  "/app/products",
  "/app/proposals",
  "/app/proposals/[id]",
  "/app/proposals/novo",
  "/app/prospecting",
  "/app/radar",
  "/app/servicos",
  "/app/settings",
  "/app/settings/aparencia",
  "/app/settings/api-tokens",
  "/app/settings/aplicativo",
  "/app/settings/atendimento",
  "/app/settings/atualizacao",
  "/app/settings/automacoes",
  "/app/settings/billing",
  "/app/settings/cadencias",
  "/app/settings/canal-oficial",
  "/app/settings/conversoes",
  "/app/settings/followup-por-etapa",
  "/app/settings/links-de-contato",
  "/app/settings/marca",
  "/app/settings/meta-ads",
  "/app/settings/metas",
  "/app/settings/notifications",
  "/app/settings/organizacoes",
  "/app/settings/profile",
  "/app/settings/recursos",
  "/app/settings/security",
  "/app/settings/servidor-mcp-externo",
  "/app/settings/tags",
  "/app/settings/templates",
  "/app/settings/tenant",
  "/app/settings/tenant/agenda",
  "/app/settings/tenant/financeiro",
  "/app/settings/tenant/pipelines",
  "/app/settings/tenant/proposals",
  "/app/settings/tenant/proposals/modelos",
  "/app/settings/tenant/proposals/modelos/[slug]",
  "/app/settings/tenant/whatsapp",
  "/app/settings/voip-trunk",
  "/app/tasks",
  "/app/tasks/planos",
  "/app/team",
  "/app/team/invite",
  "/app/team/novo",
  "/app/templates",
  "/app/vendas",
  "/app/webhooks",
  "/app/webhooks/automacoes/[id]",
];
