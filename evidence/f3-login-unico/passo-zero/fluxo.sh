#!/usr/bin/env bash
# fluxo.sh <email> <sub> <rotulo> — um login completo pelo GoTrue com o IdP simulado
set -uo pipefail
A=http://127.0.0.1:59999
EMAIL="$1"; SUB="$2"
CURL=(curl -s --noproxy '*' -o /dev/null -w '%{redirect_url}')
IDP=(--resolve idp.example.com:443:198.51.100.30 --cacert tls/ca.crt)
curl -s --noproxy '*' "${IDP[@]}" -X POST https://idp.example.com/control -d "{\"sub\":\"$SUB\",\"email\":\"$EMAIL\",\"email_verified\":true,\"name\":\"$3\"}" >/dev/null
VERIF=$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 50)
CHAL=$(printf '%s' "$VERIF" | openssl dgst -sha256 -binary | base64 | tr '+/' '-_' | tr -d '=')
L1=$("${CURL[@]}" "$A/authorize?provider=custom:idp&redirect_to=http://localhost:3000/auth/callback&code_challenge=$CHAL&code_challenge_method=s256")
echo "1) /authorize      -> ${L1%%\?*}?provider-params…"
L2=$("${CURL[@]}" "${IDP[@]}" "$L1")
echo "2) IdP /authorize  -> ${L2%%\?*}?code=…&state=…"
L3=$("${CURL[@]}" "$L2")
echo "3) GoTrue /callback -> $L3"
