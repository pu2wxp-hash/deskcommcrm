---
impacto: capacidade_nova
secao: adicionado
titulo: Entrar com outro sistema — o botão "Entrar com" de um provedor OpenID Connect próprio
---

Quem administra a instalação pode cadastrar, em "Entrar com outro sistema" (área de
administração), outro sistema que já tem as contas das pessoas — um provedor OpenID Connect.
A tela de entrar passa a mostrar "Entrar com" e o nome cadastrado, e o outro sistema pode pôr
no menu dele um atalho que abre o CRM já logado. Quem é novo segue o modo de cadastro da
instalação, como no Google; quem já tem conta liga a dela em Perfil › Contas conectadas.

A ligação a uma conta que já existe é decidida pelo banco: sem o pedido feito de dentro do CRM,
o login pelo outro sistema é recusado e nada muda na conta, e administradores da plataforma
entram só com senha. O segundo fator do CRM continua valendo. Com o outro sistema fora do ar, a
tela diz isso e a entrada por senha e Google segue normal. Para conectar e desconectar contas,
a instalação precisa de `GOTRUE_SECURITY_MANUAL_LINKING_ENABLED=true` no `.env` do Supabase;
sem ela, nada muda e a tela avisa que a instalação não permite conectar contas.
