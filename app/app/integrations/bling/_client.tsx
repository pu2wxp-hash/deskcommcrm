"use client";

/**
 * Tela Integrações › Bling (MP1, D12). Lê o retrato de
 * `GET /api/v1/integrations/bling` e pede as ações a
 * `POST /api/v1/integrations/bling/acoes`. As credenciais só vão; nunca voltam.
 */
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import { irAoDesafioDeMfa } from "@/lib/auth/ir-ao-desafio-de-mfa";
import type { RetratoDoBling } from "@/lib/bling/tela";

type Traduzir = (texto: string) => string;

function opcoesDoCanal(t: Traduzir): Array<{ valor: string; rotulo: string }> {
  return [
    { valor: "pendente", rotulo: t("Pendente — decidir") },
    { valor: "ml", rotulo: t("Mercado Livre") },
    { valor: "shopee", rotulo: t("Shopee") },
    { valor: "amazon", rotulo: t("Amazon") },
    { valor: "magalu", rotulo: t("Magalu") },
    { valor: "outro", rotulo: t("Outro marketplace") },
    { valor: "loja_propria", rotulo: t("Loja própria (não conta)") },
    { valor: "ignorar", rotulo: t("Ignorar") },
  ];
}

function rotuloDaFase(fase: string | null, t: Traduzir): string {
  switch (fase) {
    case "lendo":
      return t("Lendo os pedidos do Bling");
    case "detalhando_contatos":
      return t("Lendo os contatos dos compradores");
    case "aguardando_importar":
      return t("Ensaio pronto — esperando a importação");
    case "materializando":
      return t("Importando para o CRM");
    case "completando":
      return t("Completando itens e categorias");
    case "em_dia":
      return t("Em dia");
    default:
      return t("Ainda não começou");
  }
}

function rotuloDaConexao(estado: string, t: Traduzir): string {
  switch (estado) {
    case "conectada":
      return t("Conectada");
    case "pronta":
      return t("Credenciais salvas — falta conectar");
    case "precisa_reconectar":
      return t("Precisa reconectar");
    case "desconectada":
      return t("Desconectada");
    default:
      return t("Sem credenciais");
  }
}

function mensagemDeErro(codigo: string, t: Traduzir): string {
  switch (codigo) {
    case "estado_invalido":
      return t("A autorização expirou ou já foi usada. Tente conectar de novo.");
    case "autorizacao_recusada":
      return t("A autorização foi recusada no Bling.");
    case "nao_admin":
      return t("Só quem administra a organização pode conectar o Bling.");
    case "sem_credenciais":
      return t("Salve as credenciais do aplicativo antes de conectar.");
    case "troca_do_code":
      return t("O Bling não aceitou a autorização. Confira as credenciais e tente de novo.");
    case "conta_ilegivel":
      return t("Não foi possível ler a conta do Bling. Tente de novo.");
    case "conta_de_outra_organizacao":
      return t("Esta conta do Bling já está ligada a outra organização desta instalação.");
    case "conta_diferente":
      return t("Esta é outra conta do Bling. Para trocar, use “Trocar de conta”.");
    case "ja_conectada":
      return t("Desconecte antes de trocar as credenciais.");
    case "cifra_indisponivel":
      return t("A cifra do servidor não respondeu. Peça a quem administra a instalação para conferir.");
    default:
      return t("Algo deu errado. Tente de novo.");
  }
}

async function pedir(caminho: string, metodo: "GET" | "PATCH" | "POST", corpo?: unknown): Promise<{ ok: boolean; data?: unknown; codigo?: string }> {
  const r = await fetch(caminho, {
    method: metodo,
    headers: corpo ? { "Content-Type": "application/json" } : undefined,
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const json = (await r.json().catch(() => ({}))) as { data?: unknown; error?: { code?: string; message?: string; details?: { codigo?: string } } };
  if (r.ok) return { ok: true, data: json.data };
  if (json.error?.code === "mfa_required") irAoDesafioDeMfa();
  return { ok: false, codigo: json.error?.details?.codigo ?? json.error?.message ?? json.error?.code ?? "erro" };
}

const acao = (corpo: Record<string, unknown>) => pedir("/api/v1/integrations/bling/acoes", "POST", corpo);

/** Filtro que o botão "Levar ao funil" da lista de Contatos traz pela URL. */
export interface FunilInicial {
  marcacoes: string[];
  modo: "e" | "ou";
}

export function TelaDoBling({ funilInicial }: { funilInicial?: FunilInicial } = {}) {
  const t = useT();
  const router = useRouter();
  const params = useSearchParams();
  const [retrato, setRetrato] = useState<RetratoDoBling | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const lido = useRef(false);

  const recarregar = useCallback(async () => {
    const r = await pedir("/api/v1/integrations/bling", "GET");
    if (r.ok) setRetrato(r.data as RetratoDoBling);
  }, []);

  // Carga inicial: o estado muda no retorno da leitura, nunca dentro do efeito.
  useEffect(() => {
    let vivo = true;
    void pedir("/api/v1/integrations/bling", "GET").then((r) => {
      if (vivo && r.ok) setRetrato(r.data as RetratoDoBling);
    });
    return () => {
      vivo = false;
    };
  }, []);

  useEffect(() => {
    if (lido.current) return;
    const erro = params.get("erro");
    const conectado = params.get("conectado");
    if (!erro && !conectado) return;
    lido.current = true;
    if (conectado) toast.success(t("Bling conectado. A leitura começa no próximo minuto."));
    if (erro) toast.error(mensagemDeErro(erro, t));
    router.replace("/app/integrations/bling");
  }, [params, router, t]);

  const rodar = async (nome: string, f: () => Promise<{ ok: boolean; data?: unknown; codigo?: string }>, sucesso?: string) => {
    setOcupado(nome);
    try {
      const r = await f();
      if (!r.ok) toast.error(mensagemDeErro(r.codigo ?? "", t));
      else if (sucesso) toast.success(sucesso);
      await recarregar();
      return r;
    } finally {
      setOcupado(null);
    }
  };

  if (!retrato) return <p className="text-sm text-muted-foreground">{t("Carregando…")}</p>;

  const c = retrato.conexao;
  const e = retrato.estado;
  const conectada = c.estado === "conectada" || c.estado === "precisa_reconectar";

  return (
    <div className="space-y-6">
      <Conexao retrato={retrato} ocupado={ocupado} rodar={rodar} />

      {e && (
        <Card>
          <CardHeader>
            <CardTitle>{t("Estado e progresso")}</CardTitle>
            <CardDescription>{rotuloDaFase(e.fase, t)}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <dt className="text-muted-foreground">{t("Chamadas hoje")}</dt>
                <dd data-testid="bling-uso">
                  {e.uso_chamadas} / {e.teto_diario}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("Compradores lidos")}</dt>
                <dd data-testid="bling-compradores">
                  {retrato.compradores.total} ({retrato.compradores.com_ficha} {t("com ficha")})
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("Falhas seguidas")}</dt>
                <dd>{e.falhas_seguidas}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("Último erro")}</dt>
                <dd>{e.ultimo_erro ?? "—"}</dd>
              </div>
            </dl>
            {e.bloqueado_dia_desde && <p className="text-warning">{t("O Bling bloqueou as chamadas de hoje. A integração testa uma chamada por hora.")}</p>}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={!conectada || ocupado !== null}
                onClick={() => rodar("executar", () => acao({ acao: "executar" }), t("Execução concluída."))}
              >
                {t("Executar agora")}
              </Button>
              <Button asChild variant="outline">
                <Link href="/app/contacts?tag=mkt">{t("Ver compradores")}</Link>
              </Button>
              {opcoesDoCanal(t).filter((x) => ["ml", "shopee", "amazon", "magalu"].includes(x.valor)).map((x) => (
                <Button key={x.valor} asChild variant="ghost" size="sm">
                  <Link href={`/app/contacts?tag=mkt:${x.valor}`}>{x.rotulo}</Link>
                </Button>
              ))}
            </div>
            {retrato.execucoes.length > 0 && (
              <details>
                <summary className="cursor-pointer text-muted-foreground">{t("Últimas execuções")}</summary>
                <ul className="mt-2 space-y-1 text-xs">
                  {retrato.execucoes.map((x) => (
                    <li key={x.iniciado_em}>
                      {new Date(x.iniciado_em).toLocaleString()} · {x.fase} · {x.chamadas} {t("chamadas")}
                      {x.erro ? ` · ${x.erro}` : ""}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </CardContent>
        </Card>
      )}

      {e?.fase === "aguardando_importar" && <Ensaio ensaio={e.ensaio} ocupado={ocupado} rodar={rodar} />}

      {e && <Configuracao estado={e} ocupado={ocupado} rodar={rodar} />}

      {e?.importado_em && <LevarAoFunil retrato={retrato} ocupado={ocupado} rodar={rodar} inicial={funilInicial} />}

      {retrato.compradores.ignorados.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{t("Compradores ignorados")}</CardTitle>
            <CardDescription>{t("Fichas apagadas por uma pessoa não voltam sozinhas. “Liberar” refaz a ficha e os pedidos. Quem foi anonimizado não volta.")}</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border text-sm">
              {retrato.compradores.ignorados.map((i) => (
                <li key={i.id} className="flex items-center justify-between py-2">
                  <span>{i.nome ?? t("Sem nome")}</span>
                  {i.para_sempre ? (
                    <Badge variant="secondary">{t("Anonimizado")}</Badge>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={ocupado !== null}
                      onClick={() => rodar("liberar", () => acao({ acao: "liberar", comprador_id: i.id }), t("Comprador liberado."))}
                    >
                      {t("Liberar")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {(retrato.marcacoes_que_desligam_a_ia.length > 0 || retrato.regras_ativas.automacoes + retrato.regras_ativas.follow_ups > 0) && (
        <Card>
          <CardHeader>
            <CardTitle>{t("Avisos")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {retrato.marcacoes_que_desligam_a_ia.length > 0 && (
              <p data-testid="bling-aviso-ia">
                {t("A IA não atende contatos com estas marcações (lista de contatos internos ou de equipe):")} {retrato.marcacoes_que_desligam_a_ia.join(", ")}
              </p>
            )}
            {retrato.regras_ativas.automacoes + retrato.regras_ativas.follow_ups > 0 && (
              <p>
                {t("Regras ativas que valem para o funil MktPlaces:")} {retrato.regras_ativas.automacoes} {t("automações")}, {retrato.regras_ativas.follow_ups}{" "}
                {t("follow-ups")}
              </p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

type Rodar = (nome: string, f: () => Promise<{ ok: boolean; data?: unknown; codigo?: string }>, sucesso?: string) => Promise<{ ok: boolean; data?: unknown }>;

function Conexao({ retrato, ocupado, rodar }: { retrato: RetratoDoBling; ocupado: string | null; rodar: Rodar }) {
  const t = useT();
  const c = retrato.conexao;
  const [clientId, setClientId] = useState("");
  const [segredo, setSegredo] = useState("");
  const conectada = c.estado === "conectada" || c.estado === "precisa_reconectar";

  const conectar = async () => {
    const r = await rodar("conectar", () => acao({ acao: "conectar" }));
    const url = (r.data as { url?: string } | undefined)?.url;
    if (r.ok && url) window.location.assign(url);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {t("Conexão")}
          <Badge variant={c.estado === "conectada" ? "default" : "secondary"} data-testid="bling-estado-da-conexao">
            {rotuloDaConexao(c.estado, t)}
          </Badge>
        </CardTitle>
        <CardDescription>
          {c.empresa_nome ? `${t("Conta do Bling:")} ${c.empresa_nome}` : t("A integração só LÊ do Bling: nunca escreve, nunca altera pedido.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {!conectada && (
          <form
            className="grid gap-3 sm:grid-cols-2"
            onSubmit={async (ev) => {
              ev.preventDefault();
              const r = await rodar("credenciais", () => acao({ acao: "credenciais", client_id: clientId, client_secret: segredo }), t("Credenciais salvas."));
              if (r.ok) {
                setClientId("");
                setSegredo("");
              }
            }}
          >
            <div className="space-y-1">
              <Label htmlFor="bling-client-id">{t("Client ID do aplicativo")}</Label>
              <Input id="bling-client-id" autoComplete="off" value={clientId} onChange={(ev) => setClientId(ev.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="bling-client-secret">{t("Client secret do aplicativo")}</Label>
              <Input id="bling-client-secret" type="password" autoComplete="off" value={segredo} onChange={(ev) => setSegredo(ev.target.value)} />
            </div>
            <p className="text-xs text-muted-foreground sm:col-span-2">
              {t("No cadastro do aplicativo no Bling, marque só escopos de leitura. Editar os escopos depois revoga todas as conexões.")}
            </p>
            <div className="flex gap-2 sm:col-span-2">
              <Button type="submit" variant="outline" disabled={ocupado !== null || clientId.length < 8 || segredo.length < 8}>
                {c.tem_credenciais ? t("Trocar credenciais") : t("Salvar credenciais")}
              </Button>
              <Button type="button" disabled={!c.tem_credenciais || ocupado !== null} onClick={conectar}>
                {t("Conectar")}
              </Button>
            </div>
          </form>
        )}
        {conectada && (
          <div className="flex flex-wrap gap-2">
            {c.estado === "precisa_reconectar" && (
              <Button disabled={ocupado !== null} onClick={conectar}>
                {t("Reconectar")}
              </Button>
            )}
            <Button
              variant="outline"
              disabled={ocupado !== null}
              onClick={() => {
                if (window.confirm(t("Desconectar o Bling? Nada é apagado; a leitura para.")))
                  void rodar("desconectar", () => acao({ acao: "desconectar" }), t("Bling desconectado."));
              }}
            >
              {t("Desconectar")}
            </Button>
            <Button
              variant="ghost"
              disabled={ocupado !== null}
              onClick={() => {
                if (window.confirm(t("Trocar de conta? Os compradores da conta atual continuam contando, mas deixam de ser atualizados.")))
                  void rodar("trocar", () => acao({ acao: "trocar_conta" }), t("Pronto para conectar a outra conta."));
              }}
            >
              {t("Trocar de conta")}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Ensaio({ ensaio, ocupado, rodar }: { ensaio: unknown; ocupado: string | null; rodar: Rodar }) {
  const t = useT();
  const e = (ensaio ?? {}) as Record<string, unknown>;
  const num = (k: string) => Number(e[k] ?? 0);
  const noCrm = (e.ja_no_crm ?? {}) as Record<string, number>;
  return (
    <Card data-testid="bling-ensaio">
      <CardHeader>
        <CardTitle>{t("Ensaio da importação")}</CardTitle>
        <CardDescription>{t("Nada foi para o CRM ainda. Confira os números e confirme.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div>
            <dt className="text-muted-foreground">{t("Compradores")}</dt>
            <dd data-testid="bling-ensaio-compradores">{num("compradores")}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("Recorrentes")}</dt>
            <dd>{num("recorrentes")}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("VIP")}</dt>
            <dd>{num("vip")}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("Sem documento")}</dt>
            <dd>{num("sem_documento")}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("Já no CRM (CPF, CNPJ, telefone ou e-mail)")}</dt>
            <dd>{(noCrm.cpf ?? 0) + (noCrm.cnpj ?? 0) + (noCrm.telefone ?? 0) + (noCrm.email ?? 0)}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">{t("Lojas pendentes")}</dt>
            <dd data-testid="bling-ensaio-lojas-pendentes">{Array.isArray(e.lojas_pendentes) ? e.lojas_pendentes.length : 0}</dd>
          </div>
        </dl>
        <Button disabled={ocupado !== null} onClick={() => rodar("importar", () => acao({ acao: "importar" }), t("Importação confirmada."))}>
          {t("Importar")}
        </Button>
      </CardContent>
    </Card>
  );
}

function Configuracao({ estado, ocupado, rodar }: { estado: NonNullable<RetratoDoBling["estado"]>; ocupado: string | null; rodar: Rodar }) {
  const t = useT();
  const [lojas, setLojas] = useState<Record<string, string>>(() => Object.fromEntries(estado.lojas.map((l) => [l.id, l.canal])));
  const [situacoes, setSituacoes] = useState<Record<string, boolean>>(estado.situacoes_marcadas);
  const [familias, setFamilias] = useState<Record<string, string>>(estado.familias);
  const [baixo, setBaixo] = useState(String(estado.faixas.ticket_baixo));
  const [alto, setAlto] = useState(String(estado.faixas.ticket_alto));
  const [teto, setTeto] = useState(String(estado.teto_diario));
  const pendentes = useMemo(() => estado.lojas.filter((l) => l.canal === "pendente").length, [estado.lojas]);

  const salvar = () =>
    rodar(
      "config",
      () =>
        pedir("/api/v1/integrations/bling", "PATCH", {
          mapa_lojas: lojas,
          situacoes_marcadas: Object.fromEntries(Object.entries(situacoes).map(([k, v]) => [k, !!v])),
          familias: Object.fromEntries(Object.entries(familias).filter(([, v]) => v.trim() !== "")),
          faixas: { ticket_baixo: Number(baixo), ticket_alto: Number(alto) },
          teto_diario: Number(teto),
        }),
      t("Configuração salva. A classificação é recalculada na próxima execução."),
    );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Lojas, situações e faixas")}</CardTitle>
        {pendentes > 0 && <CardDescription className="text-warning">{t("Há lojas pendentes: os compradores delas esperam a sua decisão.")}</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        <section className="space-y-2">
          <h3 className="font-medium">{t("Lojas")}</h3>
          {estado.lojas.length === 0 && <p className="text-muted-foreground">{t("As lojas aparecem depois da primeira leitura.")}</p>}
          {estado.lojas.map((l) => (
            <div key={l.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-md p-2 ${lojas[l.id] === "pendente" ? "bg-warning/10" : ""}`}>
              <span>
                {l.nome ?? `#${l.id}`} {l.tipo ? <span className="text-xs text-muted-foreground">({l.tipo})</span> : null}
              </span>
              <select
                aria-label={l.nome ?? l.id}
                data-testid={`bling-loja-${l.id}`}
                className="rounded-md border border-border bg-background px-2 py-1"
                value={lojas[l.id] ?? "pendente"}
                onChange={(ev) => setLojas({ ...lojas, [l.id]: ev.target.value })}
              >
                {opcoesDoCanal(t).map((o) => (
                  <option key={o.valor} value={o.valor}>
                    {o.rotulo}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </section>
        {estado.situacoes.length > 0 && (
          <section className="space-y-2">
            <h3 className="font-medium">{t("Situações que contam como compra")}</h3>
            <div className="grid gap-1 sm:grid-cols-2">
              {estado.situacoes.map((s) => (
                <label key={s.id} className="flex items-center gap-2">
                  <input type="checkbox" checked={!!situacoes[String(s.id)]} onChange={(ev) => setSituacoes({ ...situacoes, [String(s.id)]: ev.target.checked })} />
                  {s.nome ?? `#${s.id}`}
                </label>
              ))}
            </div>
          </section>
        )}
        {estado.categorias.length > 0 && (
          <section className="space-y-2">
            <h3 className="font-medium">{t("Famílias de produto")}</h3>
            {estado.categorias.map((cat) => (
              <div key={cat.id} className="flex items-center gap-2">
                <span className="w-1/2 truncate">{cat.nome}</span>
                <Input className="w-1/2" value={familias[cat.id] ?? ""} placeholder={t("Família")} onChange={(ev) => setFamilias({ ...familias, [cat.id]: ev.target.value })} />
              </div>
            ))}
          </section>
        )}
        <section className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <Label htmlFor="bling-ticket-baixo">{t("Ticket baixo até (R$)")}</Label>
            <Input id="bling-ticket-baixo" inputMode="decimal" value={baixo} onChange={(ev) => setBaixo(ev.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="bling-ticket-alto">{t("Ticket alto a partir de (R$)")}</Label>
            <Input id="bling-ticket-alto" inputMode="decimal" value={alto} onChange={(ev) => setAlto(ev.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="bling-teto">{t("Teto diário de chamadas")}</Label>
            <Input id="bling-teto" inputMode="numeric" value={teto} onChange={(ev) => setTeto(ev.target.value)} />
          </div>
        </section>
        <Button disabled={ocupado !== null} onClick={salvar}>
          {t("Salvar configuração")}
        </Button>
      </CardContent>
    </Card>
  );
}

function LevarAoFunil({
  retrato,
  ocupado,
  rodar,
  inicial,
}: {
  retrato: RetratoDoBling;
  ocupado: string | null;
  rodar: Rodar;
  inicial?: FunilInicial;
}) {
  const t = useT();
  const [marcacoes, setMarcacoes] = useState(inicial?.marcacoes.join(", ") ?? "mkt");
  const [modo, setModo] = useState<"e" | "ou">(inicial?.modo ?? "e");
  // Chegando da lista de Contatos, o formulário é o destino: rola até ele.
  useEffect(() => {
    if (inicial) document.getElementById("levar-ao-funil")?.scrollIntoView({ block: "start" });
  }, [inicial]);
  const [quantidade, setQuantidade] = useState("50");
  const [previa, setPrevia] = useState<null | { entram: number; pulados: Record<string, number>; regras_ativas: { automacoes: number; follow_ups: number } }>(null);
  const filtro = () => ({
    marcacoes: marcacoes
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean),
    modo,
    quantidade: Number(quantidade),
  });

  return (
    <Card id="levar-ao-funil">
      <CardHeader>
        <CardTitle>{t("Levar ao funil")}</CardTitle>
        <CardDescription>{t("Escolhe pelos que mais gastaram e cria negócios na etapa Selecionado do funil MktPlaces. Até 300 por vez.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <Label htmlFor="bling-funil-marcacoes">{t("Marcações (separadas por vírgula)")}</Label>
            <Input id="bling-funil-marcacoes" value={marcacoes} onChange={(ev) => setMarcacoes(ev.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="bling-funil-modo">{t("Combinar")}</Label>
            <select id="bling-funil-modo" className="w-full rounded-md border border-border bg-background px-2 py-2" value={modo} onChange={(ev) => setModo(ev.target.value as "e" | "ou")}>
              <option value="e">{t("Todas (E)")}</option>
              <option value="ou">{t("Qualquer uma (OU)")}</option>
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="bling-funil-quantidade">{t("Quantidade")}</Label>
            <Input id="bling-funil-quantidade" inputMode="numeric" value={quantidade} onChange={(ev) => setQuantidade(ev.target.value)} />
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={ocupado !== null}
            onClick={async () => {
              const r = await rodar("previa", () => acao({ acao: "previa_do_funil", ...filtro() }));
              if (r.ok) setPrevia(r.data as never);
            }}
          >
            {t("Ver prévia")}
          </Button>
          <Button
            disabled={ocupado !== null || !previa || previa.entram === 0}
            onClick={async () => {
              const r = await rodar("funil", () => acao({ acao: "levar_ao_funil", ...filtro() }), t("Pedido na fila. Os negócios são criados nos próximos minutos."));
              if (r.ok) setPrevia(null);
            }}
          >
            {t("Confirmar")}
          </Button>
        </div>
        {previa && (
          <div className="rounded-md border border-border p-3" data-testid="bling-previa">
            <p>
              {t("Entram:")} {previa.entram} · {t("já em atendimento:")} {previa.pulados.ja_em_atendimento ?? 0} · {t("já no funil:")} {previa.pulados.ja_no_funil ?? 0}
            </p>
            {previa.regras_ativas.automacoes + previa.regras_ativas.follow_ups > 0 && (
              <p className="text-warning">
                {t("Atenção: os negócios criados disparam as regras ativas do funil —")} {previa.regras_ativas.automacoes} {t("automações")},{" "}
                {previa.regras_ativas.follow_ups} {t("follow-ups")}.
              </p>
            )}
          </div>
        )}
        {retrato.envios.length > 0 && (
          <ul className="space-y-1 text-xs text-muted-foreground">
            {retrato.envios.map((x) => (
              <li key={x.id}>
                {new Date(x.created_at).toLocaleString()} · {x.criados}/{x.total} {t("criados")} · {x.estado === "na_fila" ? t("na fila") : x.estado === "concluido" ? t("concluído") : t("falhou")}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
