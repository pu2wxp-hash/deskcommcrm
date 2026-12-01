"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import {
  adicionarProvedorDeEntrada,
  removerProvedorDeEntrada,
  type ResultadoDoProvedorDeEntrada,
} from "@/app/actions/admin/provedoresDeEntrada";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import type { ProvedorDoAdmin } from "@/lib/auth/provedores-proprios";

interface Props {
  /** `null` = o servidor de login não respondeu à leitura. */
  readonly provedoresIniciais: ProvedorDoAdmin[] | null;
  readonly enderecoDeVolta: string;
}

const VAZIO = { nome: "", identificador: "custom:", emissor: "", clienteId: "", segredo: "" };
type Campos = typeof VAZIO;

export function FormularioDeProvedores({ provedoresIniciais, enderecoDeVolta }: Props) {
  const t = useT();
  const router = useRouter();
  const [provedores, setProvedores] = useState(provedoresIniciais);
  const [campos, setCampos] = useState<Campos>(VAZIO);
  const [erros, setErros] = useState<Record<string, string>>({});
  const [removendo, setRemovendo] = useState<ProvedorDoAdmin | null>(null);
  const [pendente, iniciar] = useTransition();

  /** `sucesso` chega JÁ traduzido: cada chamada passa o seu literal por `t()`. */
  const aplicar = (r: ResultadoDoProvedorDeEntrada, sucesso: string): boolean => {
    if (r.ok) {
      setProvedores(r.provedores);
      setErros({});
      toast.success(sucesso);
      router.refresh();
      return true;
    }
    if ("erros" in r) {
      setErros(r.erros);
      toast.error(t("Confira os campos marcados."));
    } else {
      toast.error(t(r.erro));
    }
    return false;
  };

  const mudar = (campo: keyof Campos) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setCampos((c) => ({ ...c, [campo]: e.target.value }));

  const erroDe = (campo: keyof Campos) =>
    erros[campo] ? (
      <p className="text-xs text-destructive" data-testid={`provedor-erro-${campo}`}>
        {t(erros[campo])}
      </p>
    ) : null;

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 p-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">{t("Entrar com outro sistema")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t("Cadastre aqui outro sistema que já tem as contas das pessoas (um provedor OpenID Connect). A tela de entrar passa a mostrar \"Entrar com\" e o nome que você der. Quem já tem conta neste CRM liga a dela em Perfil › Contas conectadas.")}
        </p>
      </header>

      <Card className="flex flex-col gap-3 p-4">
        <Label htmlFor="endereco-de-volta">{t("Endereço de volta")}</Label>
        <Input id="endereco-de-volta" readOnly value={enderecoDeVolta} data-testid="provedor-endereco-de-volta" />
        <p className="text-xs text-muted-foreground">
          {t("Cadastre exatamente este endereço no outro sistema, ao criar o cliente que vai entrar aqui.")}
        </p>
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        <h2 className="text-base font-semibold">{t("Provedores cadastrados")}</h2>
        {provedores === null ? (
          <p role="alert" className="text-sm text-destructive">
            {t("Não foi possível ler a lista no servidor de login agora. Recarregue a página em instantes.")}
          </p>
        ) : provedores.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("Nenhum provedor. A tela de entrar mostra só senha e Google.")}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border" data-testid="provedores-lista">
            {provedores.map((p) => (
              <li key={p.identificador} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{p.nome}</p>
                  <p className="truncate font-mono text-xs text-muted-foreground">
                    {p.identificador} · {p.emissor}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pendente}
                  onClick={() => setRemovendo(p)}
                  data-testid={`provedor-remover-${p.identificador}`}
                >
                  {t("Remover")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="flex flex-col gap-4 p-4">
        <h2 className="text-base font-semibold">{t("Adicionar")}</h2>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="provedor-nome">{t("Nome no botão")}</Label>
          <Input id="provedor-nome" value={campos.nome} onChange={mudar("nome")} maxLength={40} data-testid="provedor-nome" />
          {erroDe("nome")}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="provedor-identificador">{t("Identificador")}</Label>
          <Input
            id="provedor-identificador"
            value={campos.identificador}
            onChange={mudar("identificador")}
            className="font-mono"
            data-testid="provedor-identificador"
          />
          <p className="text-xs text-muted-foreground">
            {t("custom: seguido de 2 a 40 letras minúsculas, números ou hífen. Não muda depois.")}
          </p>
          {erroDe("identificador")}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="provedor-emissor">{t("Emissor (https://)")}</Label>
          <Input
            id="provedor-emissor"
            value={campos.emissor}
            onChange={mudar("emissor")}
            placeholder="https://"
            data-testid="provedor-emissor"
          />
          {erroDe("emissor")}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="provedor-cliente">{t("ID do cliente")}</Label>
          <Input
            id="provedor-cliente"
            value={campos.clienteId}
            onChange={mudar("clienteId")}
            autoComplete="off"
            data-testid="provedor-cliente"
          />
          {erroDe("clienteId")}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="provedor-segredo">{t("Segredo do cliente")}</Label>
          <Input
            id="provedor-segredo"
            type="password"
            value={campos.segredo}
            onChange={mudar("segredo")}
            autoComplete="new-password"
            data-testid="provedor-segredo"
          />
          <p className="text-xs text-muted-foreground">
            {t("Fica guardado no servidor de login e nunca volta a aparecer nesta tela.")}
          </p>
          {erroDe("segredo")}
        </div>
        <div className="flex justify-end">
          <Button
            disabled={pendente}
            data-testid="provedor-adicionar"
            onClick={() =>
              iniciar(async () => {
                const r = await adicionarProvedorDeEntrada(campos);
                if (aplicar(r, t("Provedor cadastrado."))) setCampos(VAZIO);
                // O segredo nunca fica na tela depois de enviado, deu certo ou não.
                else setCampos((c) => ({ ...c, segredo: "" }));
              })
            }
          >
            {pendente ? t("Salvando…") : t("Adicionar")}
          </Button>
        </div>
      </Card>

      <AlertDialog open={removendo !== null} onOpenChange={(aberto) => !aberto && setRemovendo(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Remover este provedor?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("O botão some da tela de entrar na hora. Quem entrava só por ele precisa entrar com senha ou Google. Sessões já abertas continuam até sair.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
            <AlertDialogAction
              data-testid="provedor-confirmar-remocao"
              onClick={() => {
                const alvo = removendo;
                setRemovendo(null);
                if (!alvo) return;
                iniciar(async () => {
                  aplicar(await removerProvedorDeEntrada({ identificador: alvo.identificador }), t("Provedor removido."));
                });
              }}
            >
              {t("Remover")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
