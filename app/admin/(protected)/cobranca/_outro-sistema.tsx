"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import {
  definirProvedorDoPacote,
  desligarConsulta,
  gerarChaveDaConsulta,
  type ResultadoDaConsulta,
} from "@/app/actions/admin/consultaDeAssinaturas";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";

export interface ProvedorDoPacote {
  readonly identificador: string;
  readonly nome: string;
}

interface Props {
  readonly estado: "nunca" | "desligada" | "ligada";
  readonly provedor: string | null;
  /** `null` = o servidor de login não respondeu à leitura dos provedores. */
  readonly provedores: ProvedorDoPacote[] | null;
  readonly ultima: { em: string; quantidade: number } | null;
  readonly endereco: string;
  readonly idioma: string;
}

/**
 * Cobrança › Outro sistema (F4 §5.2): a chave que deixa um sistema parceiro
 * CONSULTAR a cobrança das empresas. A chave aparece uma vez, logo depois de gerada;
 * recarregar a página a esconde para sempre (o banco só tem o hash).
 */
export function OutroSistema({ estado: estadoInicial, provedor: provedorInicial, provedores, ultima, endereco, idioma }: Props) {
  const t = useT();
  const router = useRouter();
  const [estado, setEstado] = useState(estadoInicial);
  const [provedor, setProvedor] = useState(provedorInicial ?? "");
  const [chave, setChave] = useState<string | null>(null);
  const [confirmarDesligar, setConfirmarDesligar] = useState(false);
  const [pendente, iniciar] = useTransition();

  const aplicar = (r: ResultadoDaConsulta, sucesso: string) => {
    if (!r.ok) {
      toast.error(t(r.erro));
      return;
    }
    setEstado(r.estado);
    setChave(r.chave ?? null);
    toast.success(sucesso);
    router.refresh();
  };

  const quando = ultima ? new Intl.DateTimeFormat(idioma, { dateStyle: "short", timeStyle: "short" }).format(new Date(ultima.em)) : null;

  return (
    <div className="max-w-2xl space-y-4" data-testid="consulta-outro-sistema">
      <p className="text-sm text-muted-foreground">
        {t("Outro sistema que vende junto com este CRM pode consultar, com uma chave desta instalação, o plano e a situação de pagamento de cada empresa. A consulta só lê: nada aqui muda a cobrança.")}
      </p>

      <Card className="space-y-3 p-4">
        <h2 className="text-base font-semibold">{t("Situação")}</h2>
        <p className="text-sm" data-testid="consulta-situacao">
          {estado === "ligada" ? t("Ligada.") : estado === "desligada" ? t("Desligada: a consulta recusa qualquer chave.") : t("Nenhuma chave gerada.")}
        </p>
        <p className="text-sm text-muted-foreground" data-testid="consulta-ultima">
          {quando ? `${t("Última consulta recebida:")} ${quando} · ${ultima!.quantidade} ${t("empresa(s)")}` : t("Nenhuma consulta recebida ainda.")}
        </p>
        <p className="break-all text-xs text-muted-foreground">
          {t("Endereço da consulta:")} <code>{endereco}</code>
        </p>
      </Card>

      <Card className="space-y-3 p-4">
        <h2 className="text-base font-semibold">{t("Provedor do pacote")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("O provedor de entrada pelo qual as pessoas do outro sistema entram aqui. É ele que diz quem é o dono de cada empresa lá. Sem provedor, nenhuma empresa sai na consulta do que mudou.")}
        </p>
        {provedores === null ? (
          <p className="text-sm text-error-fg">{t("Não foi possível ler os provedores no servidor de login agora.")}</p>
        ) : provedores.length === 0 ? (
          <p className="text-sm">{t("Nenhum provedor de entrada cadastrado. Cadastre em Entrar com outro sistema.")}</p>
        ) : (
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label htmlFor="provedor-do-pacote">{t("Provedor")}</Label>
              <select
                id="provedor-do-pacote"
                data-testid="consulta-provedor"
                className="h-9 rounded-md border border-border bg-surface px-2 text-sm"
                value={provedor}
                onChange={(e) => setProvedor(e.target.value)}
              >
                <option value="">{t("Escolha")}</option>
                {provedores.map((p) => (
                  <option key={p.identificador} value={p.identificador}>
                    {p.nome} ({p.identificador})
                  </option>
                ))}
              </select>
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={pendente || provedor === "" || provedor === provedorInicial}
              data-testid="consulta-salvar-provedor"
              onClick={() => iniciar(async () => aplicar(await definirProvedorDoPacote({ provedor }), t("Provedor salvo.")))}
            >
              {t("Salvar provedor")}
            </Button>
          </div>
        )}
      </Card>

      <Card className="space-y-3 p-4">
        <h2 className="text-base font-semibold">{t("Chave")}</h2>
        <p className="text-sm text-muted-foreground">
          {t("Gerar uma chave nova invalida a anterior. Ela aparece uma vez só: copie e cole no outro sistema.")}
        </p>
        {chave && (
          <div className="space-y-1 rounded-md border border-border bg-surface-elevated p-3" data-testid="consulta-chave-gerada">
            <p className="text-sm font-medium">{t("Copie agora: esta chave não aparece de novo.")}</p>
            <code className="block break-all text-sm" data-testid="consulta-chave-texto">
              {chave}
            </code>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={pendente}
            data-testid="consulta-gerar-chave"
            onClick={() => iniciar(async () => aplicar(await gerarChaveDaConsulta(), t("Chave gerada.")))}
          >
            {estado === "ligada" ? t("Gerar chave nova") : t("Gerar chave")}
          </Button>
          {estado === "ligada" && (
            <Button type="button" variant="outline" disabled={pendente} data-testid="consulta-desligar" onClick={() => setConfirmarDesligar(true)}>
              {t("Desligar")}
            </Button>
          )}
        </div>
      </Card>

      <AlertDialog open={confirmarDesligar} onOpenChange={setConfirmarDesligar}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Desligar a consulta?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("O outro sistema para de receber as respostas na hora e mantém o último estado que viu. Para religar, gere uma chave nova.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
            <AlertDialogAction
              data-testid="consulta-confirmar-desligar"
              onClick={() =>
                iniciar(async () => {
                  aplicar(await desligarConsulta(), t("Consulta desligada."));
                  setConfirmarDesligar(false);
                })
              }
            >
              {t("Desligar")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
