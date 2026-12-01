"use client";

import { useState } from "react";

import { useT } from "@/hooks/i18n/useT";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { fusoDoNavegador } from "@/lib/tempo/fuso-do-navegador";
import { Button } from "@/components/ui/button";
import { entrarComProvedor } from "@/app/actions/auth/entrarComProvedor";
import { AvisoSemResposta, useEnvioComTeto } from "@/components/auth/teto-da-espera";
import type { ProvedorProprio } from "@/lib/auth/provedores-proprios";

/**
 * Um botão "Entrar com <nome>" por PROVEDOR DE ENTRADA PRÓPRIO (F3 §5.4), logo
 * abaixo do `EntrarComGoogle`. O nome é o cadastrado pelo dono da instalação no
 * GoTrue — dado, não texto da interface: não passa pelo `t()`, só o "Entrar com".
 *
 * Quem decide se ele aparece é a PÁGINA: no `/signup` com convite, não (D5 — o
 * convite não viaja por provedor próprio). Sem provedores, não desenha nada.
 */
export function EntrarComProvedores({ provedores, next }: { provedores: ProvedorProprio[]; next?: string }) {
  const t = useT();
  const idioma = useIdioma();
  const { pendente, semResposta, enviar } = useEnvioComTeto();
  const [erro, setErro] = useState<string | null>(null);
  const [saindo, setSaindo] = useState<string | null>(null);
  const [clicado, setClicado] = useState<string | null>(null);

  if (provedores.length === 0) return null;

  const onClick = (p: ProvedorProprio) => {
    setErro(null);
    setClicado(p.slug);
    void enviar(() => entrarComProvedor({ slug: p.slug, next, idioma, fuso: fusoDoNavegador() }), (res) => {
      if (res.ok) {
        setSaindo(p.slug);
        window.location.assign(res.url);
        return;
      }
      setErro(
        res.error === "provedor_indisponivel"
          ? `${p.nome} ${t("está fora do ar agora. Entre com senha ou Google.")}`
          : `${t("Não foi possível entrar com")} ${p.nome} ${t("agora. Tente novamente em instantes.")}`,
      );
    });
  };

  return (
    <div className="space-y-3" data-testid="entrar-com-provedores">
      {erro && (
        <div
          className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          role="alert"
        >
          {erro}
        </div>
      )}
      {semResposta && <AvisoSemResposta />}
      {provedores.map((p) => (
        <Button
          key={p.slug}
          type="button"
          variant="outline"
          className="w-full"
          disabled={pendente || saindo !== null}
          onClick={() => onClick(p)}
          data-testid={`entrar-com-provedor-${p.slug}`}
        >
          {(pendente && clicado === p.slug) || saindo === p.slug
            ? `${t("Abrindo")} ${p.nome}…`
            : `${t("Entrar com")} ${p.nome}`}
        </Button>
      ))}
    </div>
  );
}
