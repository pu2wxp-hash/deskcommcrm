import { describe, expect, it } from "vitest";

import { normalizar, numeroDoRemetente, tokenDaMensagem } from "./regra";

/**
 * Critérios 253 (reconhecimento) e 255 (número do remetente) — a regra pura.
 * A frase de exemplo é neutra de marca: a frase real vem da configuração.
 */
const FRASE = "Confirmar meu cadastro no Sistema X";

describe("tokenDaMensagem — o código depois da frase (critério 253)", () => {
  it("reconhece a mensagem pronta, com o hífen do código", () => {
    expect(tokenDaMensagem("Confirmar meu cadastro no Sistema X: ABCD-2345", FRASE)).toBe(
      "ABCD2345",
    );
  });

  it("minúsculas, sem hífen, com acento na frase e texto antes e depois", () => {
    expect(
      tokenDaMensagem("oi! cónfirmar meu cadástro no sistema x abcd2345 obrigado", FRASE),
    ).toBe("ABCD2345");
  });

  it("sem a frase → nada", () => {
    expect(tokenDaMensagem("Meu código é ABCD-2345", FRASE)).toBeNull();
  });

  it("menos de 8 caracteres válidos depois da frase → nada", () => {
    expect(tokenDaMensagem("Confirmar meu cadastro no Sistema X: ABCD-234", FRASE)).toBeNull();
    // `0`, `1`, `O`, `I` e `L` não são do alfabeto.
    expect(tokenDaMensagem("Confirmar meu cadastro no Sistema X: ABCD-2340", FRASE)).toBeNull();
    expect(tokenDaMensagem("Confirmar meu cadastro no Sistema X: LBCD-2345", FRASE)).toBeNull();
  });

  it("só os 8 seguintes contam; o resto é ignorado", () => {
    expect(tokenDaMensagem("Confirmar meu cadastro no Sistema X: ABCD-2345-ZZZZ", FRASE)).toBe(
      "ABCD2345",
    );
  });

  it("frase repetida: a primeira ocorrência seguida de código válido vence", () => {
    expect(
      tokenDaMensagem(
        "Confirmar meu cadastro no Sistema X? Confirmar meu cadastro no Sistema X: WXYZ-2345",
        FRASE,
      ),
    ).toBe("WXYZ2345");
  });

  it("frase vazia (ou só pontuação) nunca reconhece nada", () => {
    expect(tokenDaMensagem("ABCD-2345", "")).toBeNull();
    expect(tokenDaMensagem("!!! ABCD-2345", "!!!")).toBeNull();
  });

  it("texto nulo → nada", () => {
    expect(tokenDaMensagem(null, FRASE)).toBeNull();
  });

  it("normalizar: NFD, sem acentos, maiúsculas, só A-Z e 0-9", () => {
    expect(normalizar("Ação, já! 1-2")).toBe("ACAOJA12");
  });
});

describe("numeroDoRemetente — do evento, nunca da ficha (critério 255)", () => {
  it("@c.us → o número do JID", () => {
    expect(
      numeroDoRemetente({ jid: "5511987654321@c.us", telefoneDoEvento: null, encaminhada: false }),
    ).toBe("+5511987654321");
  });

  it("@s.whatsapp.net → o número do JID", () => {
    expect(
      numeroDoRemetente({
        jid: "5511987654321@s.whatsapp.net",
        telefoneDoEvento: null,
        encaminhada: false,
      }),
    ).toBe("+5511987654321");
  });

  it("@lid com o número do evento → esse número", () => {
    expect(
      numeroDoRemetente({
        jid: "123456789012345@lid",
        telefoneDoEvento: "+5521987654321",
        encaminhada: false,
      }),
    ).toBe("+5521987654321");
  });

  it("@lid sem o número do evento → null (ilegível)", () => {
    expect(
      numeroDoRemetente({ jid: "123456789012345@lid", telefoneDoEvento: null, encaminhada: false }),
    ).toBeNull();
  });

  it("número antigo de 12 dígitos sai com o nono dígito", () => {
    expect(
      numeroDoRemetente({ jid: "551187654321@c.us", telefoneDoEvento: null, encaminhada: false }),
    ).toBe("+5511987654321");
  });

  it("JID que não é de pessoa → null", () => {
    expect(
      numeroDoRemetente({ jid: "1203630000@g.us", telefoneDoEvento: null, encaminhada: false }),
    ).toBeNull();
    expect(
      numeroDoRemetente({
        jid: `${"@".repeat(500)}c.us`,
        telefoneDoEvento: null,
        encaminhada: false,
      }),
    ).toBeNull();
  });
});
