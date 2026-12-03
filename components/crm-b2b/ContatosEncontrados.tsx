"use client";

/**
 * "Outros contatos encontrados" da empresa (MP1, D11.5): tudo o que o
 * enriquecimento achou (Receita, Google Maps e o site) e não coube nos campos
 * da empresa. Cada item pode ser copiado para a ficha de um contato da empresa;
 * quem decide é a pessoa — o enriquecimento nunca copia o telefone da Receita.
 */
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";

export interface ContatoEncontrado {
  tipo: "whatsapp" | "celular" | "fixo" | "email" | "site";
  valor: string;
  origem: "receita" | "maps" | "site";
  encontrado_em: string;
}

export interface FichaDaEmpresa {
  id: string;
  rotulo: string;
}

export function ContatosEncontrados({
  empresaId,
  itens,
  fichas,
  podeCopiar,
  aoCopiar,
}: {
  empresaId: string;
  itens: ContatoEncontrado[];
  fichas: FichaDaEmpresa[];
  podeCopiar: boolean;
  aoCopiar: () => void;
}) {
  const t = useT();
  const tag = useTagDeIdioma();
  const TIPO: Record<ContatoEncontrado["tipo"], string> = {
    whatsapp: "WhatsApp",
    celular: t("Celular"),
    fixo: t("Fixo"),
    email: t("E-mail"),
    site: t("Site"),
  };
  const ORIGEM: Record<ContatoEncontrado["origem"], string> = {
    receita: t("Receita Federal"),
    maps: "Google Maps",
    site: t("Site da empresa"),
  };
  const [ficha, setFicha] = useState<string>(fichas[0]?.id ?? "");
  const [copiando, setCopiando] = useState<string | null>(null);
  const [mensagem, setMensagem] = useState<{ tipo: "ok" | "erro"; texto: string } | null>(null);
  const fichaEscolhida = fichas.some((f) => f.id === ficha) ? ficha : (fichas[0]?.id ?? "");

  async function copiar(item: ContatoEncontrado) {
    const chave = `${item.tipo}|${item.valor}`;
    setCopiando(chave);
    setMensagem(null);
    const res = await fetch(`/api/v1/companies/${empresaId}/contatos-extras`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contact_id: fichaEscolhida, tipo: item.tipo, valor: item.valor }),
    });
    const json = await res.json().catch(() => null);
    setCopiando(null);
    if (!res.ok) {
      setMensagem({ tipo: "erro", texto: (json?.error?.message as string | undefined) ?? t("Não foi possível copiar.") });
      return;
    }
    const onde = json?.data?.onde as string | undefined;
    setMensagem({
      tipo: "ok",
      texto:
        onde === "email"
          ? t("Copiado: virou o e-mail da ficha.")
          : onde === "telefone_principal"
            ? t("Copiado: virou o telefone da ficha.")
            : t("Copiado: entrou nos outros telefones da ficha."),
    });
    aoCopiar();
  }

  const copiaveis = itens.filter((i) => i.tipo !== "site");

  return (
    <Card className="space-y-3 p-4 md:col-span-2" aria-label={t("Outros contatos encontrados")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-medium">{t("Outros contatos encontrados")}</h2>
          <p className="text-xs text-muted-foreground">
            {t("O que o enriquecimento achou na Receita, no Google Maps e no site da empresa. Nada aqui é apagado pelo enriquecimento.")}
          </p>
        </div>
        {podeCopiar && copiaveis.length > 0 ? (
          fichas.length > 0 ? (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">{t("Copiar para")}</span>
              <Select value={fichaEscolhida} onValueChange={setFicha}>
                <SelectTrigger className="h-8 w-56" aria-label={t("Ficha que recebe a cópia")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {fichas.map((f) => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.rotulo}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t("Para copiar, ligue primeiro um contato a esta empresa.")}
            </p>
          )
        ) : null}
      </div>

      {mensagem ? (
        <p role={mensagem.tipo === "erro" ? "alert" : "status"} className={mensagem.tipo === "erro" ? "text-sm text-destructive" : "text-sm text-emerald-700 dark:text-emerald-400"}>
          {mensagem.texto}
        </p>
      ) : null}

      {itens.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("Nenhum contato encontrado ainda.")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th className="py-1 pr-3 font-normal">{t("Tipo")}</th>
                <th className="py-1 pr-3 font-normal">{t("Valor")}</th>
                <th className="py-1 pr-3 font-normal">{t("Origem")}</th>
                <th className="py-1 pr-3 font-normal">{t("Encontrado em")}</th>
                <th className="py-1 font-normal" />
              </tr>
            </thead>
            <tbody>
              {itens.map((i) => {
                const chave = `${i.tipo}|${i.valor}`;
                return (
                  <tr key={chave} className="border-t">
                    <td className="py-1.5 pr-3">{TIPO[i.tipo]}</td>
                    <td className="py-1.5 pr-3 font-mono text-xs">
                      {i.tipo === "site" ? (
                        <a href={i.valor} target="_blank" rel="noopener noreferrer" className="hover:underline">
                          {i.valor}
                        </a>
                      ) : (
                        i.valor
                      )}
                    </td>
                    <td className="py-1.5 pr-3">{ORIGEM[i.origem]}</td>
                    <td className="py-1.5 pr-3 text-xs text-muted-foreground">{new Date(i.encontrado_em).toLocaleDateString(tag)}</td>
                    <td className="py-1.5 text-right">
                      {podeCopiar && i.tipo !== "site" && fichas.length > 0 ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={copiando !== null}
                          onClick={() => void copiar(i)}
                          aria-label={`${t("Copiar para a ficha")}: ${i.valor}`}
                        >
                          {copiando === chave ? t("Copiando…") : t("Copiar para a ficha")}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
