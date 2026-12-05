# Evidência — botão "Aprenda aqui" (F6, E1)

Produzida por `tests/e2e/aprenda-aqui.spec.ts` (11 testes) num banco fresco do `supabase/baseline.sql` com `next start`, envs opcionais ausentes, em 05/12/2026. Jornada: J80 em `docs/testing/user-journey-map.md`.

## Tema padrão do produto (o que a spec gera)

- `evidence/f6-aprenda-aqui/conexoes-1440-aula.png` — Conexões a 1440 px: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/conexoes-1440-escuro-aula.png` — Conexões a 1440 px, tema escuro: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/conexoes-1440-escuro-fechado.png` — Conexões a 1440 px, tema escuro: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/conexoes-1440-espanhol.png` — Conexões a 1440 px em espanhol: o aviso de tradução vem acima do texto em português.
- `evidence/f6-aprenda-aqui/conexoes-1440-fechado.png` — Conexões a 1440 px: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/conexoes-1440-lista.png` — Conexões a 1440 px: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/conexoes-390-aula.png` — Conexões a 390 px: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/conexoes-390-fechado.png` — Conexões a 390 px: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/conexoes-390-lista.png` — Conexões a 390 px: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/inbox-1440-aula.png` — Inbox a 1440 px: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/inbox-1440-fechado.png` — Inbox a 1440 px: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/inbox-1440-lista.png` — Inbox a 1440 px: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/inbox-390-aula.png` — Inbox a 390 px: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/inbox-390-fechado.png` — Inbox a 390 px: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/inbox-390-lista.png` — Inbox a 390 px: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/kanban-1440-agent-aviso.png` — Funis visto pelo agent com a interface simplificada: botão presente e o aviso de que parte da aula pede administrador.
- `evidence/f6-aprenda-aqui/kanban-1440-aula.png` — Funis a 1440 px: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/kanban-1440-fechado.png` — Funis a 1440 px: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/kanban-1440-lista.png` — Funis a 1440 px: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/kanban-390-aula.png` — Funis a 390 px: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/kanban-390-fechado.png` — Funis a 390 px: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/kanban-390-lista.png` — Funis a 390 px: painel aberto na lista de aulas.

## Com as cores do molde (laranja e azul gravados no dado da organização)

O molde aprovado usa um azul-marinho como cor principal e um laranja como secundária. A cor não está no código: um script fora do repositório grava as duas em `organizations.settings` (marca e aparência) da organização de teste, captura e devolve o valor anterior. Cada tela em 1440 e 390 px, nos temas claro e escuro, em três estados: fechado, lista e aula aberta.

- `evidence/f6-aprenda-aqui/molde/conexoes-1440-claro-aula.png` — Conexões a 1440 px, tema claro: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/molde/conexoes-1440-claro-fechado.png` — Conexões a 1440 px, tema claro: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/molde/conexoes-1440-claro-lista.png` — Conexões a 1440 px, tema claro: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/molde/conexoes-1440-escuro-aula.png` — Conexões a 1440 px, tema escuro: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/molde/conexoes-1440-escuro-fechado.png` — Conexões a 1440 px, tema escuro: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/molde/conexoes-1440-escuro-lista.png` — Conexões a 1440 px, tema escuro: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/molde/conexoes-390-claro-aula.png` — Conexões a 390 px, tema claro: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/molde/conexoes-390-claro-fechado.png` — Conexões a 390 px, tema claro: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/molde/conexoes-390-claro-lista.png` — Conexões a 390 px, tema claro: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/molde/conexoes-390-escuro-aula.png` — Conexões a 390 px, tema escuro: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/molde/conexoes-390-escuro-fechado.png` — Conexões a 390 px, tema escuro: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/molde/conexoes-390-escuro-lista.png` — Conexões a 390 px, tema escuro: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/molde/inbox-1440-claro-aula.png` — Inbox a 1440 px, tema claro: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/molde/inbox-1440-claro-fechado.png` — Inbox a 1440 px, tema claro: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/molde/inbox-1440-claro-lista.png` — Inbox a 1440 px, tema claro: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/molde/inbox-1440-escuro-aula.png` — Inbox a 1440 px, tema escuro: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/molde/inbox-1440-escuro-fechado.png` — Inbox a 1440 px, tema escuro: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/molde/inbox-1440-escuro-lista.png` — Inbox a 1440 px, tema escuro: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/molde/inbox-390-claro-aula.png` — Inbox a 390 px, tema claro: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/molde/inbox-390-claro-fechado.png` — Inbox a 390 px, tema claro: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/molde/inbox-390-claro-lista.png` — Inbox a 390 px, tema claro: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/molde/inbox-390-escuro-aula.png` — Inbox a 390 px, tema escuro: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/molde/inbox-390-escuro-fechado.png` — Inbox a 390 px, tema escuro: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/molde/inbox-390-escuro-lista.png` — Inbox a 390 px, tema escuro: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/molde/kanban-1440-claro-aula.png` — Funis a 1440 px, tema claro: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/molde/kanban-1440-claro-fechado.png` — Funis a 1440 px, tema claro: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/molde/kanban-1440-claro-lista.png` — Funis a 1440 px, tema claro: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/molde/kanban-1440-escuro-aula.png` — Funis a 1440 px, tema escuro: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/molde/kanban-1440-escuro-fechado.png` — Funis a 1440 px, tema escuro: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/molde/kanban-1440-escuro-lista.png` — Funis a 1440 px, tema escuro: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/molde/kanban-390-claro-aula.png` — Funis a 390 px, tema claro: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/molde/kanban-390-claro-fechado.png` — Funis a 390 px, tema claro: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/molde/kanban-390-claro-lista.png` — Funis a 390 px, tema claro: painel aberto na lista de aulas.
- `evidence/f6-aprenda-aqui/molde/kanban-390-escuro-aula.png` — Funis a 390 px, tema escuro: aula aberta (passos, progresso, Próxima aula).
- `evidence/f6-aprenda-aqui/molde/kanban-390-escuro-fechado.png` — Funis a 390 px, tema escuro: botão no cabeçalho, painel fechado.
- `evidence/f6-aprenda-aqui/molde/kanban-390-escuro-lista.png` — Funis a 390 px, tema escuro: painel aberto na lista de aulas.

## Contraste do cabeçalho do painel

Medido no navegador (cores computadas compostas num canvas, razão WCAG), em Conexões a 1440 px com o painel aberto. Mínimos: selo 4,5:1 (texto); capelo sobre o quadrado 3:1 (ícone). Os números estão em `evidence/f6-aprenda-aqui/contraste/medidas.txt`.

- `evidence/f6-aprenda-aqui/contraste/com-secundaria-claro.png` — cabeçalho do painel, com secundária (laranja) e principal (azul), tema claro.
- `evidence/f6-aprenda-aqui/contraste/com-secundaria-escuro.png` — cabeçalho do painel, com secundária (laranja) e principal (azul), tema escuro.
- `evidence/f6-aprenda-aqui/contraste/sem-marca-claro.png` — cabeçalho do painel, sem cor nenhuma (padrão do produto), tema claro.
- `evidence/f6-aprenda-aqui/contraste/sem-marca-escuro.png` — cabeçalho do painel, sem cor nenhuma (padrão do produto), tema escuro.
- `evidence/f6-aprenda-aqui/contraste/sem-secundaria-claro.png` — cabeçalho do painel, sem secundária, principal azul, tema claro.
- `evidence/f6-aprenda-aqui/contraste/sem-secundaria-escuro.png` — cabeçalho do painel, sem secundária, principal azul, tema escuro.

## Lado a lado com o molde aprovado (painel fechado)

À esquerda a captura do molde (com a moldura do editor de design); à direita o app com as cores de teste. O molde só tem capturas com o painel fechado; a lista e a aula aberta foram comparadas com o HTML do molde, que não roda fora do editor.

- `evidence/f6-aprenda-aqui/lado-a-lado/conexoes-1440.png` — Conexões a 1440 px, comparado com a captura do molde da mesma tela.
- `evidence/f6-aprenda-aqui/lado-a-lado/conexoes-390.png` — Conexões a 390 px, comparado com a captura do molde da mesma tela.
- `evidence/f6-aprenda-aqui/lado-a-lado/inbox-1440.png` — Inbox a 1440 px, comparado com a captura do molde da mesma tela.
- `evidence/f6-aprenda-aqui/lado-a-lado/inbox-390.png` — Inbox a 390 px, comparado com a captura de Conexões no celular (o molde não tem a Inbox no celular).
- `evidence/f6-aprenda-aqui/lado-a-lado/kanban-1440.png` — Funis a 1440 px, comparado com a captura de Conexões do molde (o molde não tem Funis).
- `evidence/f6-aprenda-aqui/lado-a-lado/kanban-390.png` — Funis a 390 px, comparado com a captura de Conexões do molde (o molde não tem Funis).

## Medições em texto

- `evidence/f6-aprenda-aqui/e2e-aprenda-aqui.txt` — a lista dos 11 testes da spec e o resultado.
- `evidence/f6-aprenda-aqui/contraste/medidas.txt` — contraste do selo e do capelo nos seis casos (três combinações de cor × dois temas).
- `evidence/f6-aprenda-aqui/aceite-6-bundle.txt` — o texto das aulas fora do navegador: 0 arquivos em `.next/static`, com os controles.
