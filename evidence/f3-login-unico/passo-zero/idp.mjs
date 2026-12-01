// Provedor OIDC mínimo, só para o passo zero da F3 (não é código do produto).
import https from "node:https";
import crypto from "node:crypto";
import fs from "node:fs";

const ISSUER = "https://idp.example.com";
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
let proximo = { sub: "idp-user-1", email: "a@exemplo.test", email_verified: true, name: "Pessoa A" };
const codigos = new Map();

const b64 = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
function assinar(claims) {
  const cab = b64({ alg: "RS256", typ: "JWT", kid: "k1" });
  const corpo = b64(claims);
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${cab}.${corpo}`), privateKey).toString("base64url");
  return `${cab}.${corpo}.${sig}`;
}
function json(res, code, obj) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(obj));
}
function lerCorpo(req) {
  return new Promise((ok) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => ok(d)); });
}

https.createServer({ key: fs.readFileSync("/tls/idp.key"), cert: fs.readFileSync("/tls/idp.crt") }, async (req, res) => {
  const u = new URL(req.url, ISSUER);
  process.stdout.write(`${req.method} ${u.pathname}\n`);
  if (u.pathname === "/.well-known/openid-configuration") {
    return json(res, 200, {
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/authorize`,
      token_endpoint: `${ISSUER}/token`,
      userinfo_endpoint: `${ISSUER}/userinfo`,
      jwks_uri: `${ISSUER}/jwks`,
      response_types_supported: ["code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      code_challenge_methods_supported: ["S256"],
    });
  }
  if (u.pathname === "/jwks") return json(res, 200, { keys: [jwk] });
  if (u.pathname === "/control" && req.method === "POST") {
    proximo = JSON.parse(await lerCorpo(req));
    return json(res, 200, proximo);
  }
  if (u.pathname === "/authorize") {
    const code = crypto.randomBytes(16).toString("hex");
    codigos.set(code, { ...proximo, nonce: u.searchParams.get("nonce"), aud: u.searchParams.get("client_id") });
    const volta = new URL(u.searchParams.get("redirect_uri"));
    volta.searchParams.set("code", code);
    volta.searchParams.set("state", u.searchParams.get("state"));
    res.writeHead(302, { location: volta.toString() });
    return res.end();
  }
  if (u.pathname === "/token" && req.method === "POST") {
    const p = new URLSearchParams(await lerCorpo(req));
    const dado = codigos.get(p.get("code"));
    codigos.delete(p.get("code"));
    if (!dado) return json(res, 400, { error: "invalid_grant" });
    const agora = Math.floor(Date.now() / 1000);
    const claims = {
      iss: ISSUER, sub: dado.sub, aud: dado.aud, iat: agora, exp: agora + 300,
      email: dado.email, email_verified: dado.email_verified, name: dado.name,
    };
    if (dado.nonce) claims.nonce = dado.nonce;
    return json(res, 200, { access_token: "at-" + p.get("code"), token_type: "Bearer", expires_in: 300, id_token: assinar(claims) });
  }
  if (u.pathname === "/userinfo") return json(res, 200, proximo);
  json(res, 404, { error: "not_found" });
}).listen(443, () => process.stdout.write("idp no ar\n"));
