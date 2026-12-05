/**
 * O que o painel "Aprenda aqui" recebe da rota `GET /api/v1/ajuda/licoes`:
 * o módulo da tela, com cada aula já com ícone e cor, e os passos SEM link
 * (no painel a pessoa já está na tela — decisão de 05/12/2026 sobre a E1).
 */
import type { Role } from "@/lib/auth/types";

import { moduloDaRota } from "./curso";
import { corDaAula, iconeDaAula, type IconeDaAula } from "./icones";

export interface AulaNoPainel {
  chave: string;
  titulo: string;
  objetivo: string;
  /** A conta que fotografou a aula; `admin` vira o aviso de permissão para quem não é. */
  papel: Role;
  icone: IconeDaAula;
  cor: string;
  passos: ReadonlyArray<{ id: string; titulo: string; texto: string }>;
}

export interface ModuloNoPainel {
  id: string;
  titulo: string;
  tela: string;
  resumo: string;
  aulas: readonly AulaNoPainel[];
}

export function aulasDaTela(rota: string): ModuloNoPainel | null {
  const m = moduloDaRota(rota);
  if (!m) return null;
  return {
    id: m.id,
    titulo: m.titulo,
    tela: m.tela,
    resumo: m.resumo,
    aulas: m.licoes.map((l, i) => ({
      chave: l.chave,
      titulo: l.titulo,
      objetivo: l.objetivo,
      papel: l.papel,
      icone: iconeDaAula(l.titulo, l.id),
      cor: corDaAula(i),
      passos: l.passos.map((p) => ({ id: p.id, titulo: p.titulo, texto: p.texto })),
    })),
  };
}
