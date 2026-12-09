# RKHL CRM — o fork do DeskcommCRM

Este repositório (`pu2wxp-hash/deskcommcrm`) é um fork do
[DeskcommCRM](https://github.com/melgarafael/DeskcommCRM), de Rafael Melgaço, sob a
licença MIT (`LICENSE`, mantida como veio). Ele roda o **RKHL CRM**
(crm.rkhl.com.br) com as imagens construídas aqui.

A especificação que decide tudo abaixo é a "RKHL CRM — Especificação F1 — Fork e
esteira de atualização" (cérebro, `01 Projetos/RKHL CRM/Especificações/`).

## Ramos

| Ramo | Para quê |
| --- | --- |
| `rkhl` (padrão) | A versão do autor + as nossas mudanças. Toda mudança nossa entra por **PR em `rkhl`**; ninguém empurra direto. |
| `main` | **Não é usada e não é sincronizada.** Nada entra nela, para não disparar os workflows do autor. |
| `sync/vX.Y.Z` | Aberto pelo `rkhl-sincronizar.yml`: a release `vX.Y.Z` do autor juntada em `rkhl`. |

As tags do autor **não** existem aqui. O fork só tem as tags que o
`rkhl-release.yml` cria.

## Versões

A versão do fork tem **o mesmo número** do autor: `vX.Y.Z` do fork é o commit de
`rkhl` que contém a release `vX.Y.Z` do autor, mais as nossas mudanças. É o único
formato que o kit (`hostgator-setup-kit/`) aceita sem mudar nada nele:

- `ultima_release_estavel` lê `/releases/latest` do `origin`;
- `gravar_imagens` grava `ghcr.io/pu2wxp-hash/<imagem>:X.Y.Z` (sem o "v") nas 4 imagens;
- `trio_publicado` exige as 4 imagens públicas;
- `_runtime.sh` mostra a versão como verificada quando a imagem tem `APP_VERSION=X.Y.Z` e
  o label `org.opencontainers.image.revision` igual ao commit da tag.

As nossas mudanças saem junto com a próxima release do autor.

## O que o fork muda no código do autor

Só a lista do `RECADO_AO_FORK` (`tests/unit/namespace-das-imagens.test.ts`), apontando
para `ghcr.io/pu2wxp-hash` e `github.com/pu2wxp-hash/DeskcommCRM`:

- `IMG_NS` e a URL de `ultima_versao_publicada` em `hostgator-setup-kit/_common.sh`;
- `REPO_URL` em `hostgator-setup-kit/install.sh` e `comecar.sh`;
- o default das linhas `image:` das nossas imagens em `docker-compose.prod.yml` (quatro na v1.120.0, com a do `voice-agent`; o recado fala em três porque a do `voice-agent` saiu do compose depois);
- as três `*_IMAGE` de `.env.hostgator.example`;
- `NAMESPACE_DESTE_REPO` em `tests/unit/_identidade-deste-repo.ts`;
- o `LABEL org.opencontainers.image.source` dos 4 Dockerfiles.

Fora disso, só este arquivo, os três workflows `.github/workflows/rkhl-*.yml` e os
recursos que o fork carrega **antes do autor lançar** (lista abaixo). Cada um entrou por
cherry-pick dos commits de um PR aberto no autor, e sai daqui quando a release do autor que
o contém chegar pelo sync.

### Número das migrations do fork

O autor cria em média dezenas de migrations por dia, e o número delas (`NNNN`) sobe junto. Uma migration do fork com um número logo acima do teto do autor colide na próxima sincronização: o `manifest-x-migrations.test.ts` reprova quando um número se repete. Foi o que aconteceu com a `9511`, renumerada para `9502` no sync da 1.129.0, em 05/12/2026.

**Regra:** migration nova do fork usa um número que o autor **já passou e deixou vago** (uma lacuna antiga abaixo do teto dele), nunca o teto + 1. Para achar as lacunas: `git ls-tree --name-only <tag do autor> supabase/migrations/`, e escolher uma de meses atrás. Já em uso pelo fork: `9502` e `9510`. Renumerar é barato: o timestamp do nome é o que fixa a ordem, e no self-host o banco nasce do `baseline.sql`, não das migrations.

### Recursos que o fork adiantou (saem quando o autor lançar)

- **Atalhos externos no menu** ([melgarafael/DeskcommCRM#5436](https://github.com/melgarafael/DeskcommCRM/pull/5436),
  do ramo `f2/atalhos-externos-no-menu`; fragmento `.changes/atalhos-externos-no-menu.md`) — sai
  daqui quando o autor lançar. Até 3 links da instalação no fim do menu lateral de todas as
  empresas, cadastrados em `/admin/marca` (é por aqui que o atalho "RKHL SPY" entra). Arquivos:
  `lib/branding/atalhos-do-menu.ts`, `lib/branding/atalhos-do-menu-leitura.ts` (+ teste),
  `lib/branding/atalhos-contexto.tsx`, `app/actions/settings/updateAtalhosDoMenu.ts` (+ teste),
  `app/admin/(protected)/marca/_atalhos-do-menu.tsx` e `page.tsx`, `app/app/layout.tsx`,
  `components/shell/Sidebar.tsx`, `lib/i18n/atalhos-externos.ts` e `lib/i18n/dicionario.ts`,
  `tests/e2e/atalhos-externos-no-menu.spec.ts` (e a linha dela em `.github/workflows/e2e.yml`),
  `evidence/atalhos-externos/`, `docs/architecture/marca-propria.architecture.json`,
  `docs/testing/user-journey-map.md` (J75) e o `mapa-da-interface.md` da skill de operação.

  **No sync com a release do autor que contém o recurso:** resolver a favor da versão do
  autor, tirar esta entrada daqui e **apagar `.changes/atalhos-externos-no-menu.md`** (o
  fragmento não dá conflito e ficaria em silêncio, entrando de novo na nota da próxima versão
  do fork). Conferência no PR de sync: `ls .changes/` não pode listar nenhum fragmento desta
  seção. Se o formato da chave `APP_ATALHOS_DO_MENU` tiver mudado no autor, reconfigurar o
  atalho em `/admin/marca` depois da atualização. Se o autor recusar ou reclassificar o
  recurso, o fork mantém e a decisão fica escrita aqui.

- **Provedores de entrada próprios ("Entrar com <nome>", F3 Parte B)** — do ramo
  `feat/f3-provedores-proprios`; fragmento `.changes/provedores-de-entrada-proprios.md`. **O PR
  no autor ainda não foi aberto** (espera a revisão e o OK do Luciano); quando abrir, o número
  entra aqui. O admin da plataforma cadastra em `/admin/entrar-com-outro-sistema` um provedor
  OIDC no GoTrue; `/login` mostra "Entrar com <nome>"; `GET /auth/entrar/[slug]` é o clique
  único; Perfil › Contas conectadas liga a conta existente. É por aqui que o "Entrar com RKHL"
  entra — o nome vem do cadastro, o código não diz "RKHL". Arquivos:
  `supabase/migrations/20261201170000_9510_provedores_de_entrada_proprios.sql` e o apêndice
  dela no `supabase/baseline.sql` (antes da VARREDURA anon), o stub de `auth.identities` em
  `scripts/test-db.sh` e `scripts/selfhost-prelude.sql`, `tests/invariants/identidade-propria-guarda.test.ts`,
  `lib/auth/provedores-proprios.ts` (+ teste), `lib/auth/provedores-proprios-esquema.ts`,
  `lib/auth/entrada-com-provedor.ts`, `lib/auth/navegacao-de-fora.ts` (saiu de `proxy.ts`),
  `lib/auth/entrada-com-google.ts`, `lib/auth/public-paths.ts`, `lib/supabase/server.ts`,
  `lib/env.ts` e `.env.example` (`PROVEDORES_PROPRIOS_EMISSOR_TESTE`, só de teste),
  `lib/audit/actions.ts`, `lib/admin/navegacao.ts`, `lib/ui/icons.ts`, `lib/database.types.ts`,
  `lib/i18n/provedores-proprios.ts` e `lib/i18n/dicionario.ts`,
  `app/actions/admin/provedoresDeEntrada.ts` (+ teste), `app/actions/auth/entrarComProvedor.ts`,
  `app/actions/auth/contasConectadas.ts` (+ teste), `app/admin/(protected)/entrar-com-outro-sistema/`,
  `app/auth/entrar/[slug]/route.ts` (+ teste), `app/auth/callback/route.ts` (+
  `route.provedor-proprio.test.ts`), `app/(public)/login/page.tsx`, `app/(public)/signup/page.tsx`,
  `app/app/settings/profile/page.tsx` e `_contas-conectadas.tsx`,
  `components/auth/EntrarComProvedores.tsx`, `hostgator-setup-kit/supabase-single-server.override.yml`
  e `tests/shell/single-server-installer.test.sh`, `tests/e2e/provedores-de-entrada-proprios.spec.ts`
  (e a linha dela em `.github/workflows/e2e.yml`), `evidence/f3-login-unico/` e os documentos
  listados no PR.

  **A trava em `auth.identities` é a peça que o autor pode recusar** (D10): ela vai declarada
  no PR do autor com o motivo (a ida direta ao `/token` do GoTrue pula o `/auth/callback`). Se
  o autor recusar, o fork mantém a migration 9510 e a decisão fica escrita aqui. **No sync com
  a release do autor que contém o recurso:** resolver a favor do autor, tirar esta entrada e
  apagar `.changes/provedores-de-entrada-proprios.md`; se a migration do autor tiver outro
  número, conferir que só uma das duas fica no baseline. **Na VPS:** gravar
  `GOTRUE_SECURITY_MANUAL_LINKING_ENABLED=true` no `.env` do Supabase e recriar o auth (F3 §7.3).

- **Consulta de assinaturas por outro sistema (F4 Parte B)** — do ramo
  `feat/f4-consulta-assinaturas`; fragmento `.changes/consulta-de-assinaturas-por-outro-sistema.md`.
  **O PR no autor ainda não foi aberto** (sai depois da prova, com o OK do Luciano). Cobrança ›
  Outro sistema gera a chave da instalação (`csa_…`, só o SHA-256 em `platform_config`), escolhe o
  provedor do pacote (um `custom:*` da F3) e desliga; `GET /api/v1/parceiro/assinaturas` e `POST
  .../conferir` entregam o retrato da cobrança que o SPY consulta a cada minuto. O código não diz
  "RKHL". Arquivos: `supabase/migrations/20261202120000_9502_consulta_de_assinaturas_por_outro_sistema.sql`
  e o apêndice dela no `supabase/baseline.sql` (antes do bloco da 9243), `tests/invariants/consulta-de-assinaturas.test.ts`,
  `lib/cobranca/consulta-de-assinaturas.ts`, `lib/cobranca/sincronizar.ts` (+ teste) e
  `app/api/v1/admin/cobranca/conexao/route.ts` (+ teste) para `pago_pela_primeira_vez_em`,
  `app/api/v1/parceiro/assinaturas/` (`route.ts`, `_porta.ts`, `conferir/route.ts`, teste),
  `lib/auth/public-paths.ts`, `tests/unit/suporte-cobertura-de-efeitos.test.ts` (exceção do POST de
  leitura), `app/actions/admin/consultaDeAssinaturas.ts` (+ teste), `app/admin/(protected)/cobranca/`
  (`_abas-lista.ts`, `_abas.tsx`, `_outro-sistema.tsx`, `page.tsx`), `lib/audit/actions.ts`,
  `lib/database.types.ts`, `lib/i18n/consulta-de-assinaturas.ts` e `lib/i18n/dicionario.ts`,
  `docs/saas/cobranca.md` (seção "Outro sistema consulta as assinaturas"),
  `tests/e2e/consulta-de-assinaturas.spec.ts` (e a linha dela em `.github/workflows/e2e.yml`),
  `evidence/f4-pacote/`, `docs/architecture/consulta-de-assinaturas.architecture.json` e a J77 de
  `docs/testing/user-journey-map.md`.

  **No sync com a release do autor que contém o recurso:** resolver a favor do autor, tirar esta
  entrada e apagar o fragmento; se a migration do autor tiver outro número, conferir que só uma
  das duas fica no baseline. **Na VPS:** nada no `.env` — a chave e o provedor vivem no banco,
  pela tela (F4 §7, passo 5).

- **Confirmação de telefone por mensagem recebida (v1.2.1)** — do ramo
  `feat/v121-celular-whatsapp`; fragmento `.changes/confirmacao-de-telefone-por-mensagem.md`.
  **Candidato ao autor; o PR no autor não foi aberto** (passa pelo Luciano). Integrações com a
  chave da instalação (a da consulta de assinaturas) confirmam o celular de quem se cadastra
  nelas: a pessoa manda uma frase com um código ao número escolhido em Cobrança › Outro sistema;
  o desvio da entrada anota `{token, numero}` em `messages.metadata` e tira a mensagem do caminho
  comercial; `GET /api/v1/parceiro/celular` e `POST .../conferir` respondem ao sistema integrado.
  Módulo `confirmacao_por_mensagem`, desligado por padrão. **Sem migration.** O código não diz
  "RKHL": a marca vem da frase, que é configuração. Arquivos: `lib/confirmacao-por-mensagem/`
  (`regra.ts`, `configuracao.ts`, `desvio.ts`, `conferencia.ts` + testes),
  `app/api/v1/parceiro/celular/` (`route.ts`, `conferir/route.ts`, `_balde.ts`, teste),
  `app/actions/admin/confirmacaoPorMensagem.ts`, `app/admin/(protected)/cobranca/`
  (`_confirmacao-por-mensagem.tsx`, `page.tsx`), `lib/audit/actions.ts`, `lib/auth/public-paths.ts`,
  `lib/i18n/dicionario.ts`, `lib/recursos-opcionais/catalogo.ts`, `app/admin/(protected)/sistema/_form.tsx`,
  `tests/unit/porta-do-modulo-ligado.test.tsx`, `tests/unit/suporte-cobertura-de-efeitos.test.ts`,
  `tests/unit/confirmacao-por-mensagem-na-entrada.test.ts`, `lib/waha/ingest-remetente.test.ts`,
  `tests/invariants/confirmacao-por-mensagem.test.ts`, `tests/e2e/confirmacao-por-mensagem.spec.ts`,
  `evidence/v121-confirmacao-por-mensagem/`, `docs/architecture/confirmacao-por-mensagem.architecture.json`,
  `docs/saas/cobranca.md` e a J81 de `docs/testing/user-journey-map.md`.

  **Toque nos arquivos quentes — o que conferir em todo sync com o autor:**
  - `lib/modulos/desvios-da-entrada.ts`: os campos opcionais `channelSessionId` e `remetente` em
    `MensagemDeEntrada` e a entrada `confirmacao_por_mensagem` **depois** da Ouvidoria em
    `DESVIOS_DA_ENTRADA`;
  - `lib/channels/pos-entrada.ts`: o campo opcional `remetente` em `EntradaDeMensagem`, os dois
    campos passados em `desviadaPorModulo`, e `devolverAoEncerramentoDepoisDaNota` **exportada**
    com `quem` (motivo e ator; a satisfação usa `REENCERRA_A_SATISFACAO`, o padrão);
  - `lib/waha/ingest.ts`: `remetenteDoEvento` e a linha `remetente: remetenteDoEvento(p, chatId)`
    na chamada de `aplicarEfeitosPosEntrada` em `handleInbound`;
  - `lib/instalacao/modulos.ts`: `confirmacao_por_mensagem` em `MODULOS_OPCIONAIS`,
    `MODULOS_OPCIONAIS_POR_FLAG`, `CHAVE_DO_MODULO` e `MODULOS_SO_DA_INSTALACAO`;
  - `app/api/v1/parceiro/assinaturas/_porta.ts`: o terceiro parâmetro `baldeDeConsultas` (o
    padrão é o balde de sempre).
  Conflito numa dessas linhas: aceitar a versão do autor e recolocar o campo ou a linha.
  `pnpm vitest run lib/confirmacao-por-mensagem tests/unit/confirmacao-por-mensagem-na-entrada.test.ts lib/waha/ingest-remetente.test.ts app/api/v1/parceiro`
  acusa o que o merge apagou. **No sync com a release do autor que contém o recurso:** resolver a
  favor do autor, tirar esta entrada e apagar o fragmento. **Na VPS:** nada no `.env`; ligar o
  módulo em Sistema e escolher número e frase pela tela.

- **Aprenda aqui (F6 E1)** — do ramo `feat/aprenda-aqui`; fragmento
  `.changes/aprenda-aqui.md`. **Não há PR no autor** (a spec F6 só leva ao autor depois de
  E1–E3 no ar). O botão "Aprenda aqui · N aulas" no cabeçalho das telas que têm módulo no curso
  (`curso/licoes/`) abre o painel com as aulas daquela tela. O código não diz "RKHL": a cor é
  `--aparencia-secundaria` com a frente `--aparencia-secundaria-fg`. Arquivos:
  `lib/ajuda/gerar-indice.ts`, `scripts/gerar-indice-da-ajuda.ts` e o script `ajuda:gerar` do
  `package.json`, os dois gerados `lib/ajuda/curso-importacoes.gerado.ts` e
  `lib/ajuda/aulas-por-tela.gerado.ts`, `lib/ajuda/curso.ts`, `aulas.ts`, `icones.ts` (+ testes,
  e `fora-do-navegador.test.ts`), `app/api/v1/ajuda/licoes/route.ts` (+ teste),
  `components/ajuda/AprendaAqui.tsx`, `lib/aparencia/ajustes.ts` (+ `aparencia.test.ts`),
  `lib/i18n/aprenda-aqui.ts` e `lib/i18n/dicionario.ts`, `components/settings/CabecalhoDaSubTela.tsx`,
  `components/inbox/InboxLayout.tsx`, **uma linha `<AprendaAqui />` (e o import) em cada tela** —
  a lista é a de `tests/unit/aprenda-aqui-cobre-as-telas.test.ts` —,
  `tests/e2e/aprenda-aqui.spec.ts` (e a linha dela em `.github/workflows/e2e.yml`),
  `evidence/f6-aprenda-aqui/`, `docs/architecture/aprenda-aqui.architecture.json` e a J80 de
  `docs/testing/user-journey-map.md`.

  **Em todo sync com o autor:** rodar `pnpm ajuda:gerar` (regerar as importações do curso — o
  autor muda `curso/licoes/` e `app/app/` com frequência) e completar a cobertura do Aprenda
  aqui: `pnpm vitest run tests/unit/aprenda-aqui-cobre-as-telas.test.ts lib/ajuda` aponta a tela
  nova sem botão, a linha que o merge apagou e o gerado desatualizado. Tela nova do autor com
  módulo no curso ganha a linha `<AprendaAqui />` depois da descrição (ou do `<h1>`). Conflito
  numa dessas linhas: aceitar a versão do autor e recolocar a linha. **Na VPS:** nada.

Para conferir (troque `vX.Y.Z` pela versão do autor em que o `rkhl` está). A saída lista o
`RECADO_AO_FORK` de cima **e** os arquivos dos recursos adiantados; nada além deles:

```bash
git fetch --no-tags https://github.com/melgarafael/DeskcommCRM.git "+refs/tags/vX.Y.Z:refs/autor/vX.Y.Z"
git diff --stat refs/autor/vX.Y.Z origin/rkhl -- . ':!RKHL.md' ':!.github/workflows/rkhl-*.yml'
```

## Os workflows

| Workflow | Quando | O que faz |
| --- | --- | --- |
| `rkhl-sincronizar.yml` | Segunda, 6h de Brasília, e manual | Escolhe a última release estável do autor com **7 dias ou mais** e abre o PR `sync/vX.Y.Z` → `rkhl` com o CHANGELOG do intervalo, os arquivos alterados em caminhos sensíveis e o alerta de SQL destrutivo. Com conflito, abre o PR marcado **"CONFLITO — PRECISA DO CODE"**, sem resolver nada (o ramo é o commit puro do autor). |
| `rkhl-ci.yml` | Todo PR para `rkhl` | typecheck, lint, testes unitários (7 partes) e build. É o portão do PR de sync. |
| `rkhl-release.yml` | Merge de um PR `sync/vX.Y.Z`, ou manual com o número (primeira versão) | Confere tudo, constrói e publica as 4 imagens (só **amd64**), confere de fora, sem login, que estão públicas, e só então cria a tag e a release com os **digests**. Também aponta `stable` para a versão. |

**As imagens saem como índice.** Cada imagem é construída só para `linux/amd64` e
publicada primeiro em `X.Y.Z-amd64`. Depois, a tag `X.Y.Z` vira um **índice** (OCI
image index) com essa única entrada, como o `juntar-manifestos` do autor faz com
amd64 + arm64.
- **Por que o índice:** sem ele, `X.Y.Z` seria um manifesto OCI de imagem única. O
  `ghcr_status` do kit pede só índice OCI, manifest list e manifesto docker v2, e o
  GHCR responde **404** para um manifesto OCI simples sem esses tipos. O pré-voo do
  `update.sh` na VPS faria o mesmo pedido e recusaria a atualização. Foi o que
  aconteceu no run 46008040971.
- **O que o job `publicar` confere antes de criar a tag e a release:**
  - que `X.Y.Z` é índice, só com `linux/amd64`, e aponta para a imagem construída;
  - `ghcr_status` = 200, `trio_publicado` e `preflight_imagens_crm X.Y.Z linux/amd64`;
  - `APP_VERSION` e `revision` puxados pela própria tag `X.Y.Z`.
- **O que a release registra:** o digest do índice e o da imagem amd64.
- As tags `X.Y.Z-amd64` ficam no GHCR, mas o kit não as usa.

**Juntar um PR de sync: sempre "Create a merge commit".** Squash ou rebase cortam a
história do autor, e a próxima sincronização daria conflito em tudo. O
`rkhl-release.yml` recusa publicar um commit que não contém a release do autor com
o mesmo número, ou que não tem as nossas mudanças (o `IMG_NS` do fork).

**Os workflows do autor ficam desligados no fork** (`gh workflow disable`):
`release.yml`, `publish-image.yml`, `relogio.yml`, `vigia-de-colisao.yml`, `e2e.yml`,
`perf.yml`, `mysql-integracao.yml` e `acolhida.yml`. Eles precisam de segredos do
autor, só servem à `main` dele ou publicariam código sem revisão. Um workflow
**novo** do autor nasce ligado no fork: o PR de sync avisa quando aparece um.

**Testes do autor sobre `.github/workflows`.**
- Dois testes do autor tratam a pasta como um conjunto fechado dele:
  - `workflows-tem-permissions` (escopos de escrita só com justificativa);
  - `gatilho-dos-jobs-de-entrega` (todo job num mapa).
- Os `rkhl-*.yml` não estão nesses mapas. Editar os mapas seria mudar teste do autor e dar conflito a cada sincronização.
- Por isso o `rkhl-ci` tira os `rkhl-*.yml` da pasta antes do `test:unit`: a suíte roda inteira, e esses dois testes seguem vigiando os workflows do autor como na casa dele.
- Para rodar igual na sua máquina: `mkdir -p /tmp/rkhl && mv .github/workflows/rkhl-*.yml /tmp/rkhl/ && pnpm test:unit; mv /tmp/rkhl/rkhl-*.yml .github/workflows/`.

### O segredo `RKHL_BOT_TOKEN`

Um token de acesso **fine-grained**, só deste repositório, com estas permissões de
repositório em **leitura e escrita**:
- Contents;
- Pull requests;
- Workflows.

Validade de 1 ano. Ele fica em Settings › Secrets and variables › Actions ›
`RKHL_BOT_TOKEN` e é usado **só** no `rkhl-sincronizar.yml` e no `rkhl-release.yml`.
O GitHub não deixa o `GITHUB_TOKEN` fazer isso:
- o que o `GITHUB_TOKEN` cria não dispara outros workflows, e o `rkhl-ci` não rodaria no PR;
- o `GITHUB_TOKEN` não pode empurrar mudanças em `.github/workflows`.

O GHCR continua sendo publicado pelo `GITHUB_TOKEN`, porque o token fine-grained não
tem acesso a pacotes. **Ao vencer, a sincronização para**: renove antes.

### Pacotes públicos

Pacote novo no GHCR nasce **privado**, e o repositório ser público não muda isso.
Na primeira publicação, o `rkhl-release.yml` para antes de criar a tag, com o aviso
de 403. Nessa hora, cada uma das 4 imagens precisa ser trocada uma vez para
**Public**:
- onde: github.com/users/pu2wxp-hash/packages/container/`<imagem>`/settings;
- as imagens: `deskcommcrm`, `deskcomm-worker`, `deskcomm-scheduler` e `deskcomm-voice-agent`.

Depois disso, rode de novo os jobs que falharam.

## Atualizar o servidor

Pelo **botão de atualização do painel do CRM** (`/admin`). Com o `origin` do servidor
no fork, o `agent.sh` (cron de root) oferece a última release do fork e roda o
`update.sh`, que faz backup. Quem pode clicar: só platform admin.

Antes de cada atualização:
1. **snapshot do VPS** no painel da Hostinger: é a volta atrás real, porque o
   `restore.sh` só restaura em banco vazio;
2. pelo menos **20 GB livres** no disco.

A ordem é: release publicada → snapshot → botão no painel → conferência.

## Voltar atrás

- O caminho principal é **restaurar o snapshot** pela Hostinger.
- O caminho sem snapshot vale só se o banco não foi afetado, e mantém o mesmo número com as imagens do autor:

```bash
cd /root/deskcommcrm
git remote remove origin                  # o fork
git remote rename upstream-autor origin   # o autor, guardado na virada
git tag -l 'v*' | xargs -r git tag -d
git fetch --tags origin
bash hostgator-setup-kit/update.sh --to vX.Y.Z --force
```

Toda troca de `origin` (a virada e a volta) apaga as tags locais e busca de novo.
O motivo: o `git fetch --tags` não sobrescreve uma tag local que já existe, e o
`update.sh` seguiria a tag velha.
