"use client";

/**
 * Empresas › Enriquecimento (MP1, D11 e D12). Só quem administra a organização
 * vê: a rota responde 403 aos demais e a seção some.
 *
 *   - interruptor (desligado por padrão) — liga SÓ o Google Maps e o site; a
 *     consulta à Receita roda sempre que o módulo de empresas está ligado;
 *   - a chave de mapas (só se está configurada e os 4 últimos caracteres);
 *   - tetos mensais por SKU e o uso do mês;
 *   - as filas (Receita, Maps, site) e o último erro do Google, dito em frase.
 */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";

interface Painel {
  ligado: boolean;
  teto_text_search: number;
  teto_details: number;
  chave: { configurada: boolean; ultimos4: string | null };
  maps_ultimo_erro: { motivo: string; mensagem: string; detalhe: string | null; em: string | null } | null;
  uso: { mes: string; text_search_pro: number; place_details_enterprise: number };
  filas: { receita: number; maps: number; site: number };
  receita_pausada_ate: string | null;
}

export function PainelDoEnriquecimento() {
  const t = useT();
  const tag = useTagDeIdioma();
  const [painel, setPainel] = useState<Painel | null>(null);
  const [oculto, setOculto] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [salvo, setSalvo] = useState(false);
  const [tetoBusca, setTetoBusca] = useState("");
  const [tetoDetalhes, setTetoDetalhes] = useState("");

  const aplicar = useCallback((p: Painel) => {
    setPainel(p);
    setTetoBusca(String(p.teto_text_search));
    setTetoDetalhes(String(p.teto_details));
  }, []);

  const carregar = useCallback(async () => {
    const res = await fetch("/api/v1/companies/enriquecimento");
    if (res.status === 403 || res.status === 404) {
      setOculto(true);
      return;
    }
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.data) {
      setErro((json?.error?.message as string | undefined) ?? t("Não foi possível ler o enriquecimento."));
      return;
    }
    aplicar(json.data as Painel);
  }, [aplicar, t]);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function gravar(mudanca: Record<string, unknown>) {
    setSalvando(true);
    setErro(null);
    setSalvo(false);
    const res = await fetch("/api/v1/companies/enriquecimento", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(mudanca),
    });
    const json = await res.json().catch(() => null);
    setSalvando(false);
    if (!res.ok || !json?.data) {
      setErro((json?.error?.message as string | undefined) ?? t("Não foi possível salvar."));
      return;
    }
    aplicar(json.data as Painel);
    setSalvo(true);
  }

  /** As frases de `MENSAGEM_DO_ERRO_DO_MAPS`, como literais para o dicionário. */
  function mensagemDoErro(motivo: string): string {
    switch (motivo) {
      case "api_desativada":
        return t("O Google recusou a busca: a Places API (New) não está habilitada nesta chave. No Google Cloud, habilite a \"Places API (New)\" no projeto da chave e, se a chave tiver restrição de API, inclua-a.");
      case "chave_recusada":
        return t("O Google recusou a chave: ela é inválida ou tem uma restrição que não inclui a Places API (New). Confira a chave em IA › Provedores › Mapas.");
      case "cota":
        return t("O Google recusou por cota ou faturamento. Confira o faturamento do projeto da chave no Google Cloud.");
      case "rede":
        return t("O Google não respondeu. A próxima rodada tenta de novo.");
      default:
        return t("O Google recusou a busca por um motivo que não reconhecemos. A próxima rodada tenta de novo.");
    }
  }

  if (oculto) return null;
  if (!painel) {
    return erro ? (
      <Card className="p-4 text-sm text-destructive" role="alert">
        {erro}
      </Card>
    ) : null;
  }

  const tetosValidos = /^\d{1,7}$/.test(tetoBusca) && /^\d{1,7}$/.test(tetoDetalhes);
  const tetosMudaram =
    tetoBusca !== String(painel.teto_text_search) || tetoDetalhes !== String(painel.teto_details);

  return (
    <Card className="space-y-4 p-4" aria-label={t("Enriquecimento")}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-2xl">
          <h2 className="font-medium">{t("Enriquecimento")}</h2>
          <p className="text-sm text-muted-foreground">
            {t("A Receita Federal é consultada para toda empresa com CNPJ. O interruptor liga também a busca no Google Maps e a leitura do site da empresa, que trazem site, telefone, WhatsApp e e-mail.")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Switch
            id="enriquecimento-ligado"
            checked={painel.ligado}
            disabled={salvando}
            onCheckedChange={(v) => void gravar({ ligado: v })}
          />
          <Label htmlFor="enriquecimento-ligado">{t("Google Maps e site")}</Label>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <div className="space-y-1 text-sm">
          <h3 className="text-xs font-medium uppercase text-muted-foreground">{t("Chave de mapas")}</h3>
          {painel.chave.configurada ? (
            <p>
              {t("Configurada")} <span className="font-mono">••••{painel.chave.ultimos4}</span>
            </p>
          ) : (
            <p className="text-amber-700 dark:text-amber-400">{t("Nenhuma chave de mapas configurada.")}</p>
          )}
          <Link href="/app/ai/providers" className="text-xs underline-offset-2 hover:underline">
            {t("Configurar em IA › Provedores")}
          </Link>
          <p className="text-xs text-muted-foreground">
            {t("A chave precisa ter a Places API (New) habilitada no Google Cloud.")}
          </p>
        </div>

        <div className="space-y-1 text-sm">
          <h3 className="text-xs font-medium uppercase text-muted-foreground">{t("Uso no mês")}</h3>
          <p>
            {t("Buscas (Text Search Pro)")}: <strong>{painel.uso.text_search_pro}</strong> / {painel.teto_text_search}
          </p>
          <p>
            {t("Detalhes (Place Details Enterprise)")}: <strong>{painel.uso.place_details_enterprise}</strong> /{" "}
            {painel.teto_details}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("Ao chegar ao teto, a fila do Maps para até o mês virar e a Central avisa.")}
          </p>
        </div>

        <div className="space-y-1 text-sm">
          <h3 className="text-xs font-medium uppercase text-muted-foreground">{t("Filas")}</h3>
          <p>
            {t("Receita Federal")}: <strong>{painel.filas.receita}</strong>
          </p>
          <p>
            Google Maps: <strong>{painel.filas.maps}</strong>
          </p>
          <p>
            {t("Site da empresa")}: <strong>{painel.filas.site}</strong>
          </p>
          {!painel.ligado ? (
            <p className="text-xs text-muted-foreground">{t("Maps e site só andam com o interruptor ligado.")}</p>
          ) : null}
          {painel.receita_pausada_ate ? (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              {t("A consulta à Receita está pausada até")} {new Date(painel.receita_pausada_ate).toLocaleTimeString(tag)}
            </p>
          ) : null}
        </div>
      </div>

      {painel.maps_ultimo_erro ? (
        <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
          <p className="font-medium">{t("O Google recusou a última busca")}</p>
          <p>{mensagemDoErro(painel.maps_ultimo_erro.motivo)}</p>
        </div>
      ) : null}

      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (tetosValidos) void gravar({ teto_text_search: Number(tetoBusca), teto_details: Number(tetoDetalhes) });
        }}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="teto-text-search">{t("Teto mensal de buscas")}</Label>
          <Input
            id="teto-text-search"
            inputMode="numeric"
            className="w-32"
            value={tetoBusca}
            onChange={(e) => setTetoBusca(e.target.value.trim())}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="teto-details">{t("Teto mensal de detalhes")}</Label>
          <Input
            id="teto-details"
            inputMode="numeric"
            className="w-32"
            value={tetoDetalhes}
            onChange={(e) => setTetoDetalhes(e.target.value.trim())}
          />
        </div>
        <Button type="submit" variant="outline" disabled={salvando || !tetosValidos || !tetosMudaram}>
          {salvando ? t("Salvando…") : t("Salvar tetos")}
        </Button>
        <p className="w-full text-xs text-muted-foreground">
          {t("O Google cobra por conta de cobrança: 5.000 buscas e 1.000 detalhes grátis por mês. Os tetos contam também as buscas sem correspondência.")}
        </p>
      </form>

      {erro ? (
        <p role="alert" className="text-sm text-destructive">
          {erro}
        </p>
      ) : salvo ? (
        <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">
          {t("Salvo.")}
        </p>
      ) : null}
    </Card>
  );
}
