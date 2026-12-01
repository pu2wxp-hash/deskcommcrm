#!/usr/bin/env bash
# ligacao-manual.sh <email> <senha> <sub-no-idp> <com_pedido:sim|nao>
# O caminho do "Conectar" (F3 D4.2) no GoTrue real: sessão por senha, pedido
# gravado PELA SESSÃO (RLS), GET /user/identities/authorize (linkIdentity), IdP, /callback.
set -uo pipefail
A=http://127.0.0.1:59999
EMAIL="$1"; SENHA="$2"; SUB="$3"; PEDIDO="$4"
IDP=(--resolve idp.example.com:443:198.51.100.30 --cacert tls/ca.crt)
ANON_JWT=$(cat service.jwt)
TOKEN=$(curl -s --noproxy '*' -X POST "$A/token?grant_type=password" -H 'content-type: application/json' -d "{\"email\":\"$EMAIL\",\"password\":\"$SENHA\"}" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>process.stdout.write(JSON.parse(d).access_token||""))')
UID_=$(printf '%s' "$TOKEN" | cut -d. -f2 | tr '_-' '/+' | base64 -d 2>/dev/null | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{process.stdout.write(JSON.parse(d+"}".repeat(0)).sub)}catch{process.stdout.write(JSON.parse(d+"}").sub)}})')
echo "sessão por senha: user $UID_"
if [ "$PEDIDO" = sim ]; then
  docker exec p0-db psql postgresql://postgres:senha-p0@127.0.0.1:5432/postgres -tAq -c "begin; set local role authenticated; select set_config('request.jwt.claims', '{\"sub\":\"$UID_\",\"role\":\"authenticated\"}', true); insert into public.pedidos_de_conexao_de_conta(user_id, provider) values ('$UID_','custom:idp'); commit;" >/dev/null && echo "pedido gravado pela sessão"
fi
curl -s --noproxy '*' "${IDP[@]}" -X POST https://idp.example.com/control -d "{\"sub\":\"$SUB\",\"email\":\"outra-conta-no-idp@exemplo.test\",\"email_verified\":true,\"name\":\"Conta no IdP\"}" >/dev/null
VERIF=$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 50)
CHAL=$(printf '%s' "$VERIF" | openssl dgst -sha256 -binary | base64 | tr '+/' '-_' | tr -d '=')
L1=$(curl -s --noproxy '*' -H "Authorization: Bearer $TOKEN" "$A/user/identities/authorize?provider=custom:idp&redirect_to=http://localhost:3000/auth/callback&code_challenge=$CHAL&code_challenge_method=s256&skip_http_redirect=true" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const j=JSON.parse(d);process.stdout.write(j.url||JSON.stringify(j))})')
echo "1) /user/identities/authorize -> ${L1%%\?*}"
L2=$(curl -s --noproxy '*' -o /dev/null -w '%{redirect_url}' "${IDP[@]}" "$L1")
echo "2) IdP /authorize -> ${L2%%\?*}?code=…"
L3=$(curl -s --noproxy '*' -o /dev/null -w '%{redirect_url}' "$L2")
echo "3) GoTrue /callback -> ${L3%%#*}"
