"use client";

/**
 * O BOTÃO "APRENDA AQUI" (spec F6, E1 — molde aprovado em 04/12/2026).
 *
 * Entra no cabeçalho de cada tela de `/app` que tem módulo no curso como UMA
 * linha, sem props: `<AprendaAqui />`. Linha única é de propósito — os arquivos
 * que o recebem mudam muito do lado do autor, e uma linha sem argumentos é o
 * menor conflito possível numa sincronização.
 *
 * ─── Quando aparece ─────────────────────────────────────────────────────────
 *
 * Só quando a rota ATUAL é exatamente a `tela` de um módulo do curso (mapa
 * gerado `aulas-por-tela.gerado.ts`, sem texto de aula). Página de detalhe
 * (`/app/contacts/<id>`) não tem botão: as aulas dela ficam na tela-pai. Estar
 * na tela basta — o filtro do menu é apresentação, não autorização, e não
 * esconde as aulas da tela que a pessoa já está lendo.
 *
 * ─── Cor ────────────────────────────────────────────────────────────────────
 *
 * Só tokens. O fundo é a cor de destaque da organização
 * (`--aparencia-secundaria`) com a frente calculada para ela
 * (`--aparencia-secundaria-fg`); sem secundária, a cor de ação do tema. O
 * cabeçalho do painel usa o par do item ativo do menu. Nenhuma cor de marca
 * mora neste arquivo: a das aulas é a paleta neutra de `lib/ajuda/icones.ts`.
 *
 * ─── Texto ──────────────────────────────────────────────────────────────────
 *
 * Chega ao abrir, por `GET /api/v1/ajuda/licoes?rota=…`. O texto das aulas é o
 * do curso, exatamente; só a interface passa pelo dicionário.
 */
import {
  BookOpen,
  Clock,
  Eye,
  GraduationCap,
  LayoutGrid,
  Pencil,
  ShieldCheck,
  Sparkles,
  X,
  type LucideIcon,
} from "lucide-react";
import { usePathname } from "next/navigation";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { AULAS_POR_TELA } from "@/lib/ajuda/aulas-por-tela.gerado";
import type { AulaNoPainel, ModuloNoPainel } from "@/lib/ajuda/aulas";
import type { IconeDaAula } from "@/lib/ajuda/icones";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { roleAtLeast } from "@/lib/auth/types";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";
import { cn } from "@/lib/utils";

const ICONES: Record<IconeDaAula, LucideIcon> = {
  olho: Eye,
  escudo: ShieldCheck,
  relogio: Clock,
  brilho: Sparkles,
  lapis: Pencil,
  grade: LayoutGrid,
  livro: BookOpen,
};

/** A cor de destaque da organização e a frente legível sobre ela. */
const DESTAQUE = "var(--aparencia-secundaria, var(--color-accent))";
const DESTAQUE_FG = "var(--aparencia-secundaria-fg, var(--color-accent-fg))";
/** O par do item ativo do menu (cabeçalho do painel e "Próxima aula"). */
const ATIVO = "var(--aparencia-menu-ativo-fundo, var(--color-accent))";
const ATIVO_TEXTO = "var(--aparencia-menu-ativo-texto, var(--color-accent-fg))";
/**
 * Quadrado do capelo e selo "APRENDA AQUI", sobre o cabeçalho do painel (que é
 * `ATIVO`). A cor de destaque só entra quando a organização tem secundária: sem
 * ela, `DESTAQUE` cairia em `--color-accent`, a mesma cor do fundo do
 * cabeçalho, e o selo sumia (revisão do PR #14). O fallback de `var()` é
 * exatamente "a variável não existe", e `--aparencia-secundaria` e o `-fg`
 * nascem juntos (`lib/aparencia/ajustes.ts`).
 *
 * O selo é TEXTO e precisa de 4,5:1 contra o cabeçalho. No tema escuro o
 * cabeçalho vira um tom claro da cor principal, e a secundária por cima dele
 * mediu 1,06:1 (laranja sobre o azul-claro; `evidence/f6-aprenda-aqui/contraste/`).
 * Por isso, no escuro, o selo usa a frente do próprio cabeçalho, sempre. O
 * quadrado não tem esse problema: o capelo é desenhado com `-fg` SOBRE a
 * secundária, e esse par é legível por construção.
 */
const SELO_CLASSE =
  "text-[color:var(--aparencia-secundaria,var(--aparencia-menu-ativo-texto,var(--color-accent-fg)))] dark:text-[color:var(--aparencia-menu-ativo-texto,var(--color-accent-fg))]";
const QUADRADO_FUNDO = `var(--aparencia-secundaria, color-mix(in srgb, ${ATIVO_TEXTO} 16%, transparent))`;
const QUADRADO_ICONE = `var(--aparencia-secundaria-fg, ${ATIVO_TEXTO})`;

const estiloDoBotao: CSSProperties = {
  background: DESTAQUE,
  color: DESTAQUE_FG,
  boxShadow: `0 4px 14px color-mix(in srgb, ${DESTAQUE} 45%, transparent)`,
};
const estiloDoQuadrado: CSSProperties = { background: DESTAQUE_FG, color: DESTAQUE };
const estiloDoSelo: CSSProperties = {
  background: `color-mix(in srgb, ${DESTAQUE_FG} 12%, transparent)`,
};

/** Um painel por vez na página inteira (ai/runs tem dois botões). */
let painelAbertoNaPagina = false;

/** O módulo já lido, por rota: reabrir o painel não pede o curso de novo. */
const lidos = new Map<string, ModuloNoPainel | null>();

async function pedirModulo(rota: string): Promise<ModuloNoPainel | null> {
  const res = await apiClient.get<{ data: { modulo: ModuloNoPainel | null } }>(
    `/api/v1/ajuda/licoes?rota=${encodeURIComponent(rota)}`,
  );
  lidos.set(rota, res.data.modulo);
  return res.data.modulo;
}

type Estado =
  { tipo: "carregando" } | { tipo: "erro" } | { tipo: "pronto"; modulo: ModuloNoPainel | null };

export function AprendaAqui() {
  const t = useT();
  const pathname = usePathname() ?? "";
  const total = AULAS_POR_TELA[pathname];
  const botao = useRef<HTMLButtonElement>(null);
  const [aberto, setAberto] = useState(false);

  const fechar = useCallback(() => {
    painelAbertoNaPagina = false;
    setAberto(false);
    // O foco volta ao botão que abriu, depois que o painel sai da árvore.
    requestAnimationFrame(() => botao.current?.focus());
  }, []);

  if (!total) return null;

  const naInbox = pathname === "/app/inbox";
  const rotuloDasAulas = total === 1 ? t("1 aula") : t("{n} aulas").replace("{n}", String(total));

  const botaoDaTela = (
    <>
      <button
        ref={botao}
        type="button"
        data-testid="aprenda-aqui"
        aria-haspopup="dialog"
        aria-expanded={aberto}
        onClick={() => {
          if (painelAbertoNaPagina) return;
          painelAbertoNaPagina = true;
          setAberto(true);
        }}
        style={estiloDoBotao}
        className={cn(
          "inline-flex items-center border-0 font-extrabold focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-ring",
          naInbox
            ? "min-h-11 w-full justify-center gap-2 rounded-[11px] px-2 text-sm"
            : "mt-2.5 min-h-12 w-fit gap-2.5 self-start rounded-xl py-0 pr-4 pl-2 text-base md:rounded-[14px] md:pr-[18px]",
        )}
      >
        <span
          aria-hidden="true"
          style={estiloDoQuadrado}
          className={cn(
            "inline-flex shrink-0 items-center justify-center",
            naInbox
              ? "size-[26px] rounded-lg"
              : "size-[30px] rounded-[9px] md:size-[34px] md:rounded-[10px]",
          )}
        >
          <GraduationCap size={naInbox ? 18 : 20} strokeWidth={2} />
        </span>
        {t("Aprenda aqui")}
        <span
          style={estiloDoSelo}
          className={cn(
            "rounded-full font-semibold",
            naInbox ? "px-[7px] py-0.5 text-xs" : "px-[9px] py-[3px] text-[13px]",
          )}
        >
          {rotuloDasAulas}
        </span>
      </button>
      {aberto ? <Painel rota={pathname} total={total} onFechar={fechar} /> : null}
    </>
  );

  // Na Inbox o botão mora na coluna da lista, logo abaixo de "Iniciar conversa"
  // (molde de 04/12): largura da coluna, 8 px abaixo do botão de cima.
  return naInbox ? <div className="px-3 pt-2">{botaoDaTela}</div> : botaoDaTela;
}

function Painel({ rota, total, onFechar }: { rota: string; total: number; onFechar: () => void }) {
  const t = useT();
  const idioma = useIdioma();
  const { activeOrg } = useAuth();
  const tituloId = useId();
  const caixa = useRef<HTMLDivElement>(null);
  const titulo = useRef<HTMLHeadingElement>(null);
  const corpo = useRef<HTMLDivElement>(null);
  const [entrou, setEntrou] = useState(false);
  const [aula, setAula] = useState<number | null>(null);
  const [estado, setEstado] = useState<Estado>(() =>
    lidos.has(rota) ? { tipo: "pronto", modulo: lidos.get(rota) ?? null } : { tipo: "carregando" },
  );

  // O estado só muda na volta da resposta (`.then`): o "carregando" inicial
  // já vem do `useState`, e "Tentar de novo" o põe antes de pedir.
  const buscar = useCallback(() => {
    let vivo = true;
    pedirModulo(rota).then(
      (modulo) => {
        if (vivo) setEstado({ tipo: "pronto", modulo });
      },
      (err: unknown) => {
        if (!vivo) return;
        // 401: o aviso de sessão expirada que o produto já mostra, e o painel fecha.
        if (err instanceof ApiError && err.status === 401) {
          showApiError(err);
          onFechar();
          return;
        }
        setEstado({ tipo: "erro" });
      },
    );
    return () => {
      vivo = false;
    };
  }, [rota, onFechar]);

  const tentarDeNovo = () => {
    setEstado({ tipo: "carregando" });
    buscar();
  };

  useEffect(() => (lidos.has(rota) ? undefined : buscar()), [rota, buscar]);

  // Entra deslizando (200 ms); o foco vai para o título.
  useEffect(() => {
    const quadro = requestAnimationFrame(() => setEntrou(true));
    titulo.current?.focus();
    return () => cancelAnimationFrame(quadro);
  }, []);

  // Trocar de aula leva o foco e a rolagem ao topo do painel.
  useEffect(() => {
    corpo.current?.scrollTo({ top: 0 });
    titulo.current?.focus();
  }, [aula]);

  function teclado(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === "Escape") {
      e.stopPropagation();
      onFechar();
      return;
    }
    if (e.key !== "Tab" || !caixa.current) return;
    // Foco preso no painel: do último volta ao primeiro, e vice-versa.
    const focaveis = [
      ...caixa.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      ),
    ];
    if (focaveis.length === 0) return;
    const primeiro = focaveis[0]!;
    const ultimo = focaveis[focaveis.length - 1]!;
    const ativo = document.activeElement;
    if (e.shiftKey && (ativo === primeiro || ativo === titulo.current)) {
      e.preventDefault();
      ultimo.focus();
    } else if (!e.shiftKey && ativo === ultimo) {
      e.preventDefault();
      primeiro.focus();
    }
  }

  const modulo = estado.tipo === "pronto" ? estado.modulo : null;
  const aulas = modulo?.aulas ?? [];
  const n = estado.tipo === "pronto" ? aulas.length : total;
  const atual = aula !== null ? aulas[aula] : undefined;
  const nomeDaTela = modulo?.titulo ?? "";
  const cabecalho = atual
    ? nomeDaTela
    : [nomeDaTela, n === 1 ? t("1 aula") : t("{n} aulas").replace("{n}", String(n))]
        .filter(Boolean)
        .join(" · ");

  return createPortal(
    <div className="fixed inset-0 z-[60]" data-testid="aprenda-aqui-painel">
      <div aria-hidden="true" className="absolute inset-0 bg-black/35" onClick={onFechar} />
      <div
        ref={caixa}
        role="dialog"
        aria-modal="true"
        aria-labelledby={tituloId}
        onKeyDown={teclado}
        className={cn(
          "absolute inset-y-0 right-0 flex w-full flex-col bg-card text-card-foreground shadow-2xl md:w-[460px]",
          "transition-transform duration-200 ease-out motion-reduce:transition-none",
          entrou ? "translate-x-0" : "translate-x-full motion-reduce:translate-x-0",
        )}
      >
        <div
          className="flex shrink-0 items-center justify-between gap-3 px-5 py-[18px]"
          style={{ background: ATIVO, color: ATIVO_TEXTO }}
        >
          <div className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden="true"
              data-testid="aprenda-aqui-quadrado"
              className="flex size-10 shrink-0 items-center justify-center rounded-[11px]"
              style={{ background: QUADRADO_FUNDO, color: QUADRADO_ICONE }}
            >
              <GraduationCap size={22} strokeWidth={2} />
            </span>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span
                data-testid="aprenda-aqui-selo"
                className={cn("text-xs font-bold tracking-[.06em] uppercase", SELO_CLASSE)}
              >
                {t("Aprenda aqui")}
              </span>
              <h2
                id={tituloId}
                ref={titulo}
                tabIndex={-1}
                className="m-0 truncate text-[19px] leading-tight font-bold outline-hidden"
              >
                {cabecalho || t("Aprenda aqui")}
              </h2>
            </div>
          </div>
          <button
            type="button"
            aria-label={t("Fechar")}
            onClick={onFechar}
            className="flex size-11 shrink-0 items-center justify-center rounded-[11px] border bg-transparent"
            style={{
              borderColor: `color-mix(in srgb, ${ATIVO_TEXTO} 35%, transparent)`,
              color: "inherit",
            }}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div
          ref={corpo}
          className="flex flex-1 flex-col gap-2.5 overflow-y-auto px-5 pt-[18px] pb-6"
        >
          {estado.tipo === "carregando" ? (
            <div aria-busy="true" aria-live="polite" className="flex flex-col gap-2.5">
              <span className="sr-only">{t("Carregando…")}</span>
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  data-testid="aprenda-aqui-esqueleto"
                  className="h-[92px] animate-pulse rounded-[14px] border-[1.5px] border-border bg-muted motion-reduce:animate-none"
                />
              ))}
            </div>
          ) : estado.tipo === "erro" ? (
            <div role="alert" className="flex flex-col items-start gap-3 py-2">
              <p className="m-0 text-sm">{t("Não foi possível abrir as aulas agora.")}</p>
              <button
                type="button"
                onClick={tentarDeNovo}
                className="min-h-11 rounded-[11px] border border-border px-4 text-sm font-semibold"
              >
                {t("Tentar de novo")}
              </button>
            </div>
          ) : aulas.length === 0 ? (
            <p className="m-0 py-2 text-sm text-muted-foreground">
              {t("Ainda não há aulas para esta tela.")}
            </p>
          ) : atual && aula !== null ? (
            <AulaAberta
              aula={atual}
              posicao={aula}
              total={aulas.length}
              proxima={aulas[aula + 1]}
              mostrarAvisoDePapel={
                atual.papel === "admin" && !roleAtLeast(activeOrg?.role, "admin")
              }
              semTraducao={idioma !== "pt-BR"}
              onVoltar={() => setAula(null)}
              onProxima={() => setAula(aula + 1)}
            />
          ) : (
            <>
              <p className="m-0 mb-1 text-sm leading-normal text-muted-foreground">
                {modulo?.resumo}
              </p>
              {aulas.map((a, i) => (
                <CartaoDaAula key={a.chave} aula={a} posicao={i} onAbrir={() => setAula(i)} />
              ))}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function IconeDaAulaNoQuadrado({
  aula,
  tamanho,
  className,
}: {
  aula: AulaNoPainel;
  tamanho: number;
  className: string;
}) {
  const Icone = ICONES[aula.icone];
  return (
    <span
      aria-hidden="true"
      className={cn("flex shrink-0 items-center justify-center text-white", className)}
      style={{ background: aula.cor }}
    >
      <Icone size={tamanho} strokeWidth={2} />
    </span>
  );
}

function CartaoDaAula({
  aula,
  posicao,
  onAbrir,
}: {
  aula: AulaNoPainel;
  posicao: number;
  onAbrir: () => void;
}) {
  const t = useT();
  const k = aula.passos.length;
  const rotulo = (
    k === 1 ? t("Aula {n} · 1 passo") : t("Aula {n} · {k} passos").replace("{k}", String(k))
  ).replace("{n}", String(posicao + 1));
  return (
    <button
      type="button"
      onClick={onAbrir}
      data-testid="aprenda-aqui-aula"
      className={cn(
        "flex items-start gap-3 rounded-[14px] border-[1.5px] border-border bg-card p-3 text-left text-card-foreground",
        "transition-[transform,background-color,border-color] duration-150 hover:-translate-y-0.5 hover:bg-muted",
        "hover:border-[color:var(--aparencia-menu-ativo-fundo,var(--color-accent))] motion-reduce:transition-none motion-reduce:hover:translate-y-0",
      )}
    >
      <IconeDaAulaNoQuadrado aula={aula} tamanho={24} className="size-11 rounded-xl" />
      <span className="flex min-w-0 flex-col gap-[3px]">
        <span className="text-xs font-bold text-muted-foreground uppercase">{rotulo}</span>
        <span className="text-[15px] font-bold">{aula.titulo}</span>
        <span className="text-[13px] leading-[1.45] text-muted-foreground">{aula.objetivo}</span>
      </span>
    </button>
  );
}

function AulaAberta({
  aula,
  posicao,
  total,
  proxima,
  mostrarAvisoDePapel,
  semTraducao,
  onVoltar,
  onProxima,
}: {
  aula: AulaNoPainel;
  posicao: number;
  total: number;
  proxima: AulaNoPainel | undefined;
  mostrarAvisoDePapel: boolean;
  semTraducao: boolean;
  onVoltar: () => void;
  onProxima: () => void;
}) {
  const t = useT();
  const progresso = `${Math.round(((posicao + 1) / total) * 100)}%`;
  return (
    <>
      <button
        type="button"
        onClick={onVoltar}
        className="min-h-11 self-start border-0 bg-transparent p-0 text-[13px] font-semibold text-foreground"
      >
        ← {t("Todas as aulas desta tela")}
      </button>
      <div className="flex items-center gap-3">
        <IconeDaAulaNoQuadrado aula={aula} tamanho={28} className="size-[52px] rounded-[14px]" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-xs font-bold text-muted-foreground uppercase">
            {t("Aula {n} de {total}")
              .replace("{n}", String(posicao + 1))
              .replace("{total}", String(total))}
          </span>
          <h3 className="m-0 text-[19px] leading-tight font-extrabold">{aula.titulo}</h3>
        </div>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-[3px] bg-muted"
        role="progressbar"
        aria-valuemin={1}
        aria-valuemax={total}
        aria-valuenow={posicao + 1}
        aria-label={t("Progresso nas aulas desta tela")}
      >
        <div className="h-1.5" style={{ background: aula.cor, width: progresso }} />
      </div>
      {semTraducao ? (
        <p className="m-0 rounded-lg border border-border px-3 py-2 text-[13px] text-muted-foreground">
          {t("Esta lição ainda não tem tradução")}
        </p>
      ) : null}
      <p className="m-0 text-sm leading-normal text-muted-foreground">{aula.objetivo}</p>
      {mostrarAvisoDePapel ? (
        <p
          className="m-0 text-[13px] text-muted-foreground"
          data-testid="aprenda-aqui-aviso-de-papel"
        >
          {t("Parte desta lição pode exigir permissão de administrador")}
        </p>
      ) : null}
      {aula.passos.map((p, i) => (
        <div key={p.id} className="flex gap-3 rounded-xl bg-muted p-3.5">
          <span
            aria-hidden="true"
            className="flex size-[30px] shrink-0 items-center justify-center rounded-full text-sm font-extrabold"
            style={{ background: DESTAQUE, color: DESTAQUE_FG }}
          >
            {i + 1}
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <b className="text-[15px] font-bold">{p.titulo}</b>
            <span className="text-sm leading-[1.55]">{p.texto}</span>
          </div>
        </div>
      ))}
      {proxima ? (
        <button
          type="button"
          onClick={onProxima}
          className="min-h-12 rounded-xl border-0 px-4 text-[15px] font-bold"
          style={{ background: ATIVO, color: ATIVO_TEXTO }}
        >
          {t("Próxima aula: {titulo}").replace("{titulo}", proxima.titulo)} →
        </button>
      ) : null}
    </>
  );
}
