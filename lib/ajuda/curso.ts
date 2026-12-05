/**
 * O ÍNDICE DO CURSO para a Ajuda dentro do produto (F6, E1) — SÓ DO SERVIDOR.
 *
 * Importa o texto inteiro do curso (`curso-importacoes.gerado.ts`); nunca
 * importe este arquivo de um componente cliente. O botão "Aprenda aqui" usa só
 * `aulas-por-tela.gerado.ts`, e o texto chega pela rota
 * `GET /api/v1/ajuda/licoes`.
 *
 * ─── Três fatos do curso que este índice trata ─────────────────────────────
 *
 * 1. `id` de lição SE REPETE entre módulos (`conhecendo-a-tela` existe em
 *    dezenas). Toda referência a uma lição usa a chave `"<modulo>/<licao>"`.
 * 2. A `rota` dos passos traz DADO DE DEMONSTRAÇÃO (UUID de semente, `?id=`).
 *    Para casar, a parte depois de `?` cai e cada segmento vira o nome da pasta
 *    (`[id]`); para virar link, só sobra rota sem segmento dinâmico (com
 *    segmento, o link sobe para a rota-pai estática) e só o parâmetro `aba`.
 * 3. Passo sem `rota` continua na tela do anterior (`curso/licao.ts`); o
 *    primeiro herda a `tela` do módulo.
 *
 * `antes`, `destaques` e `clicar` (do capturador de fotos) são descartados.
 */
import { Modulo } from "@/curso/licao";
import type { Role } from "@/lib/auth/types";

import { MODULOS_DO_CURSO, ROTAS_DO_APP } from "./curso-importacoes.gerado";

export interface PassoDaAjuda {
  id: string;
  titulo: string;
  texto: string;
  /** A tela do passo, no padrão das pastas (`/app/companies/[id]`); `null` se não casa com tela nenhuma. */
  tela: string | null;
  /** Para onde um link do passo leva (sem UUID de demonstração); `null` sem tela. */
  link: string | null;
}

export interface LicaoDaAjuda {
  /** `"<modulo>/<licao>"` — única no índice inteiro. */
  chave: string;
  id: string;
  titulo: string;
  objetivo: string;
  /** A conta usada para FOTOGRAFAR a lição — nunca a audiência. Vira só um aviso. */
  papel: Role;
  busca: readonly string[];
  passos: readonly PassoDaAjuda[];
}

export interface ModuloDaAjuda {
  id: string;
  titulo: string;
  tela: string;
  resumo: string;
  licoes: readonly LicaoDaAjuda[];
}

const ehDinamico = (seg: string) => /^\[.+\]$/.test(seg);
const segmentos = (rota: string) => rota.split("/").filter(Boolean);
const ROTAS = new Set(ROTAS_DO_APP);

/**
 * A pasta de `app/app/**` que atende este caminho (sem `?`), ou `null`.
 * Entre as candidatas vence a de mais segmentos estáticos: `/app/settings/tenant`
 * é a pasta própria, não um `[id]` qualquer.
 */
export function padraoDaRota(caminho: string): string | null {
  const segs = segmentos(caminho.split("?")[0] ?? "");
  let melhor: string | null = null;
  let estaticos = -1;
  for (const rota of ROTAS_DO_APP) {
    const ps = segmentos(rota);
    if (ps.length !== segs.length) continue;
    let ok = true;
    let n = 0;
    for (let i = 0; i < ps.length; i++) {
      if (ehDinamico(ps[i]!)) continue;
      if (ps[i] !== segs[i]) {
        ok = false;
        break;
      }
      n++;
    }
    if (ok && n > estaticos) {
      melhor = rota;
      estaticos = n;
    }
  }
  return melhor;
}

/**
 * O link de uma rota de passo: a própria rota quando é estática (com `?aba=`
 * preservado), senão a rota-pai estática mais próxima que é tela.
 */
export function linkDaRota(rota: string): string | null {
  const padrao = padraoDaRota(rota);
  if (!padrao) return null;
  const ps = segmentos(padrao);
  if (!ps.some(ehDinamico)) {
    const aba = new URLSearchParams(rota.split("?")[1] ?? "").get("aba");
    return aba ? `${padrao}?aba=${encodeURIComponent(aba)}` : padrao;
  }
  for (let n = ps.length - 1; n >= 1; n--) {
    const pai = "/" + ps.slice(0, n).join("/");
    if (!ps.slice(0, n).some(ehDinamico) && ROTAS.has(pai)) return pai;
  }
  return null;
}

interface Indice {
  modulos: readonly ModuloDaAjuda[];
  porTela: ReadonlyMap<string, ModuloDaAjuda>;
  porChave: ReadonlyMap<string, LicaoDaAjuda>;
}

function montar(): Indice {
  const modulos: ModuloDaAjuda[] = MODULOS_DO_CURSO.map((cru) => {
    const m = Modulo.parse(cru);
    return {
      id: m.id,
      titulo: m.titulo,
      tela: m.tela,
      resumo: m.resumo,
      licoes: m.licoes.map((l) => {
        let rotaAtual: string = m.tela;
        const passos = l.passos.map((p) => {
          if (p.rota) rotaAtual = p.rota;
          return {
            id: p.id,
            titulo: p.titulo,
            texto: p.texto,
            tela: padraoDaRota(rotaAtual),
            link: linkDaRota(rotaAtual),
          };
        });
        return {
          chave: `${m.id}/${l.id}`,
          id: l.id,
          titulo: l.titulo,
          objetivo: l.objetivo,
          papel: l.papel,
          busca: l.busca,
          passos,
        };
      }),
    };
  });
  const porTela = new Map(modulos.map((m) => [m.tela, m]));
  const porChave = new Map(modulos.flatMap((m) => m.licoes.map((l) => [l.chave, l] as const)));
  return { modulos, porTela, porChave };
}

let indice: Indice | null = null;

/** O índice, montado uma vez por processo. */
export function indiceDoCurso(): Indice {
  indice ??= montar();
  return indice;
}

/**
 * O módulo da tela em que a pessoa está. A rota atual (sem `?`) casa pelo
 * padrão das pastas; sem módulo nessa tela, vale a rota-pai mais longa que
 * tenha um (`/app/companies/<uuid>` → Empresas).
 */
export function moduloDaRota(rotaAtual: string): ModuloDaAjuda | null {
  const { porTela } = indiceDoCurso();
  const padrao = padraoDaRota(rotaAtual) ?? (rotaAtual.split("?")[0] ?? "");
  const ps = segmentos(padrao);
  for (let n = ps.length; n >= 1; n--) {
    const m = porTela.get("/" + ps.slice(0, n).join("/"));
    if (m) return m;
  }
  return null;
}
