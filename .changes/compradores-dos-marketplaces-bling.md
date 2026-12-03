---
impacto: capacidade_nova
secao: adicionado
titulo: Compradores dos marketplaces pelo Bling — importação, marcações e "Levar ao funil"
---

Em Integrações › Bling, quem administra a organização conecta a conta do Bling
(com o aplicativo próprio, por OAuth) e o CRM lê os pedidos de venda dos
marketplaces — Mercado Livre, Shopee, Amazon, Magalu e outros. Antes de criar
qualquer coisa, a tela mostra um ensaio: quantos compradores, de quais canais,
quantos já estão no CRM e quais lojas precisam de decisão. Só depois de
"Importar" as fichas aparecem em Contatos, uma por comprador (o mesmo CPF em dois
marketplaces vira uma ficha só), com marcações `mkt:*` (canal, recência, faixa de
ticket, VIP, UF), campos em reais e os pedidos na própria ficha.

Importar não cria negócio, conversa, mensagem nem entra em campanha: o comprador
fica quieto até alguém escolher. "Levar ao funil" leva os escolhidos (por
marcação, até 300 por vez, pelo gasto) para a etapa "Selecionado" do funil
MktPlaces, com aviso das automações ativas. Depois disso, cada compra nova vira
uma atividade no negócio.

A leitura segue sozinha (de hora em hora, com o recálculo diário às 03h), respeita
os limites do Bling, avisa na Central quando precisa de reconexão ou de uma
decisão sobre loja nova, e Desconectar revoga o acesso no Bling sem apagar nada.
Fichas apagadas ou anonimizadas não voltam, e a exportação LGPD do titular inclui
os pedidos dele. Sem conectar o Bling, nada muda.
