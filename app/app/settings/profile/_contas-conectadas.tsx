"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { conectarProvedor, desconectarIdentidade } from "@/app/actions/auth/contasConectadas";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useT } from "@/hooks/i18n/useT";
import type { ProvedorProprio } from "@/lib/auth/provedores-proprios";

export interface IdentidadeDaConta {
  id: string;
  /** `email`, `google`, `custom:<slug>`… */
  provider: string;
}

interface Props {
  readonly identidades: IdentidadeDaConta[];
  readonly provedores: ProvedorProprio[];
  /** Admin da plataforma entra só com senha: os botões de conectar somem (D4.1). */
  readonly adminDaPlataforma: boolean;
}

const MENSAGENS: Record<string, string> = {
  manual_linking_disabled: "A instalação não permite conectar contas.",
  admin_da_plataforma: "Administradores da plataforma entram só com senha.",
  provedor_indisponivel: "O outro sistema está fora do ar agora. Tente de novo em instantes.",
  mfa_required: "Confirme a verificação em duas etapas nesta sessão antes de mudar as formas de entrar.",
  suporte: "Saia do acompanhamento administrativo antes de mudar as formas de entrar.",
  ja_conectado: "Esta conta já está conectada.",
  unica_forma: "Esta é a única forma de entrar na conta: conecte outra antes de desconectar.",
};

/**
 * Perfil › CONTAS CONECTADAS (F3 §5.7): as formas de entrar desta conta.
 *
 * - "Conectar <nome>" para cada provedor próprio ainda não ligado — escondido
 *   para admin da plataforma;
 * - "Desconectar" só quando há OUTRA forma de entrar.
 */
export function ContasConectadas({ identidades, provedores, adminDaPlataforma }: Props) {
  const t = useT();
  const router = useRouter();
  const [pendente, iniciar] = useTransition();
  const [saindo, setSaindo] = useState(false);

  const nomeDe = (provider: string): string => {
    if (provider === "email") return t("E-mail e senha");
    if (provider === "google") return "Google";
    const proprio = provedores.find((p) => `custom:${p.slug}` === provider);
    return proprio?.nome ?? provider;
  };
  const ligados = new Set(identidades.map((i) => i.provider));
  const paraConectar = adminDaPlataforma ? [] : provedores.filter((p) => !ligados.has(`custom:${p.slug}`));
  const podeDesconectar = identidades.length > 1;

  const recusar = (erro: string) => toast.error(t(MENSAGENS[erro] ?? "Não foi possível concluir agora. Tente de novo em instantes."));

  return (
    <Card className="flex max-w-xl flex-col gap-3 p-6" data-testid="contas-conectadas">
      <div>
        <h2 className="text-base font-semibold">{t("Contas conectadas")}</h2>
        <p className="text-sm text-muted-foreground">{t("As formas de entrar nesta conta.")}</p>
      </div>
      <ul className="flex flex-col divide-y divide-border">
        {identidades.map((i) => (
          <li key={i.id} className="flex items-center justify-between gap-3 py-2" data-testid={`conta-conectada-${i.provider}`}>
            <span className="text-sm">{nomeDe(i.provider)}</span>
            {podeDesconectar && (
              <Button
                variant="outline"
                size="sm"
                disabled={pendente || saindo}
                onClick={() =>
                  iniciar(async () => {
                    const r = await desconectarIdentidade({ identidadeId: i.id });
                    if (!r.ok) {
                      recusar(r.erro);
                      return;
                    }
                    toast.success(t("Conta desconectada."));
                    router.refresh();
                  })
                }
              >
                {t("Desconectar")}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {paraConectar.length > 0 && (
        <div className="flex flex-col gap-2">
          {paraConectar.map((p) => (
            <Button
              key={p.slug}
              variant="outline"
              disabled={pendente || saindo}
              data-testid={`conectar-provedor-${p.slug}`}
              onClick={() =>
                iniciar(async () => {
                  const r = await conectarProvedor({ slug: p.slug });
                  if (!r.ok) {
                    recusar(r.erro);
                    return;
                  }
                  setSaindo(true);
                  window.location.assign(r.url);
                })
              }
            >
              {t("Conectar")} {p.nome}
            </Button>
          ))}
        </div>
      )}
    </Card>
  );
}
