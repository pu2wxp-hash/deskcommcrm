"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";

import { salvarConfirmacaoPorMensagem } from "@/app/actions/admin/confirmacaoPorMensagem";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import type { OrganizacaoComNumeros } from "@/lib/confirmacao-por-mensagem/configuracao";

const ROTULO_DO_STATUS: Record<string, string> = {
  WORKING: "conectado",
  SCAN_QR_CODE: "esperando o QR code",
  STARTING: "iniciando",
  STOPPED: "parado",
  FAILED: "com falha",
};

interface Props {
  readonly organizacoes: OrganizacaoComNumeros[];
  readonly sessaoEscolhida: string | null;
  readonly frase: string;
  readonly moduloLigado: boolean;
  readonly endereco: string;
}

/**
 * Cobrança › Outro sistema: o número que recebe a mensagem de confirmação de
 * telefone e a frase que a identifica (`lib/confirmacao-por-mensagem/`). Só
 * números conectados por QR, agrupados pela organização, com o estado da sessão.
 */
export function ConfirmacaoPorMensagem({
  organizacoes,
  sessaoEscolhida,
  frase: fraseInicial,
  moduloLigado,
  endereco,
}: Props) {
  const t = useT();
  const router = useRouter();
  const [sessao, setSessao] = useState(sessaoEscolhida ?? "");
  const [frase, setFrase] = useState(fraseInicial);
  const [pendente, iniciar] = useTransition();

  const escolhida =
    organizacoes.flatMap((o) => o.numeros).find((n) => n.channelSessionId === sessao) ?? null;
  const mudou = sessao !== (sessaoEscolhida ?? "") || frase.trim() !== fraseInicial;

  const salvar = () =>
    iniciar(async () => {
      const r = await salvarConfirmacaoPorMensagem({ channel_session_id: sessao, frase });
      if (!r.ok) {
        toast.error(t(r.erro));
        return;
      }
      toast.success(t("Confirmação salva."));
      router.refresh();
    });

  return (
    <Card className="max-w-2xl space-y-3 p-4" data-testid="confirmacao-por-mensagem">
      <h2 className="text-base font-semibold">{t("Confirmação do celular por mensagem")}</h2>
      <p className="text-sm text-muted-foreground">
        {t(
          "O outro sistema confirma o celular de quem se cadastra nele pedindo que a pessoa mande uma frase com um código para um número conectado aqui. Essa mensagem não vira card nem atendimento, e nada é respondido. Usa a mesma chave da consulta acima.",
        )}
      </p>
      {!moduloLigado && (
        <p className="text-sm text-warning-fg" data-testid="confirmacao-modulo-desligado">
          {t(
            "O recurso está desligado nesta instalação: ligue Confirmação de telefone por mensagem recebida em",
          )}{" "}
          <Link href="/admin/sistema" className="underline">
            {t("Sistema")}
          </Link>
          .
        </p>
      )}

      <div className="space-y-1">
        <Label htmlFor="numero-de-confirmacao">{t("Número de confirmação do cadastro")}</Label>
        {organizacoes.length === 0 ? (
          <p className="text-sm" data-testid="confirmacao-sem-numeros">
            {t("Nenhum número conectado por QR code nesta instalação.")}
          </p>
        ) : (
          <select
            id="numero-de-confirmacao"
            data-testid="confirmacao-numero"
            className="h-9 w-full rounded-md border border-border bg-surface px-2 text-sm"
            value={sessao}
            onChange={(e) => setSessao(e.target.value)}
          >
            <option value="">{t("Escolha")}</option>
            {organizacoes.map((o) => (
              <optgroup key={o.organizationId} label={o.nome}>
                {o.numeros.map((n) => (
                  <option key={n.channelSessionId} value={n.channelSessionId}>
                    {(n.numero ?? n.nome ?? t("sem número")) +
                      ` (${t(ROTULO_DO_STATUS[n.status] ?? n.status)})`}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
        {escolhida && (
          <p className="text-xs text-muted-foreground" data-testid="confirmacao-estado-da-sessao">
            {t("Estado da sessão:")} {t(ROTULO_DO_STATUS[escolhida.status] ?? escolhida.status)}
            {escolhida.status !== "WORKING" &&
              ` — ${t("enquanto não estiver conectado, o outro sistema recebe que não há número de confirmação.")}`}
          </p>
        )}
      </div>

      <div className="space-y-1">
        <Label htmlFor="frase-de-confirmacao">{t("Frase de confirmação")}</Label>
        <Input
          id="frase-de-confirmacao"
          data-testid="confirmacao-frase"
          maxLength={80}
          value={frase}
          onChange={(e) => setFrase(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">
          {t(
            "A mensagem é reconhecida quando contém esta frase seguida do código de 8 caracteres. Acentos, maiúsculas e espaços não importam.",
          )}
        </p>
      </div>

      <p className="text-xs break-all text-muted-foreground">
        {t("Endereço da consulta:")} <code>{endereco}</code>
      </p>
      <Button
        type="button"
        disabled={pendente || sessao === "" || frase.trim() === "" || !mudou}
        data-testid="confirmacao-salvar"
        onClick={salvar}
      >
        {t("Salvar")}
      </Button>
    </Card>
  );
}
