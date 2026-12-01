/**
 * O que `/admin/entrar-com-outro-sistema` aceita para cadastrar um provedor de
 * entrada próprio (F3 §5.3). Módulo PURO — a tela e a action usam o mesmo.
 *
 * O GoTrue também confere o emissor (https, resolve o nome e recusa IP privado)
 * ao criar, mas a recusa dele chega como texto em inglês e repete o que foi
 * enviado. Aqui a recusa vem antes, em português, e sem ecoar a entrada.
 */
import { z } from "zod";

/** `custom:` + 2 a 40 entre letras minúsculas, números e hífen. */
export const FORMATO_DO_IDENTIFICADOR = /^custom:[a-z0-9-]{2,40}$/;

/** Os escopos são fixos: sem campos avançados (F3 §5.3). */
export const ESCOPOS_DO_PROVEDOR = ["openid", "email", "profile"] as const;

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * O host do emissor é um NOME público: com ponto, sem IP literal (v4 ou v6), sem
 * loopback e sem os nomes de rede privada. É conferência de forma — quem resolve
 * o nome e recusa IP privado depois do DNS é o próprio GoTrue.
 */
export function hostDoEmissorAceito(host: string): boolean {
  const h = host.toLowerCase();
  if (h === "" || !h.includes(".")) return false;
  if (h.startsWith("[") || h.includes(":")) return false; // IPv6 literal
  if (IPV4.test(h)) return false; // IPv4 literal (10.x, 127.x, 192.168.x, públicos…)
  if (h === "localhost" || h.endsWith(".localhost")) return false;
  if (/\.(local|internal|lan|home|intranet|corp)$/.test(h)) return false;
  return true;
}

export function emissorAceito(bruto: string): boolean {
  if (/\s/.test(bruto)) return false;
  let url: URL;
  try {
    url = new URL(bruto);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password || url.search || url.hash) return false;
  return hostDoEmissorAceito(url.hostname);
}

export const esquemaDoProvedorNovo = z.object({
  nome: z
    .string()
    .trim()
    .min(2, "Dê um nome de 2 a 40 caracteres.")
    .max(40, "Dê um nome de 2 a 40 caracteres.")
    .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v), "O nome tem caractere que não aparece na tela."),
  identificador: z
    .string()
    .trim()
    .regex(FORMATO_DO_IDENTIFICADOR, "Use custom: seguido de 2 a 40 letras minúsculas, números ou hífen."),
  emissor: z
    .string()
    .trim()
    .max(2048, "Use o endereço https:// público do outro sistema.")
    .refine(emissorAceito, "Use o endereço https:// público do outro sistema (sem IP, sem localhost, sem rede interna)."),
  clienteId: z.string().trim().min(1, "Cole o id do cliente.").max(512, "O id do cliente é longo demais."),
  segredo: z.string().min(1, "Cole o segredo.").max(1024, "O segredo é longo demais."),
});

export type ProvedorNovo = z.infer<typeof esquemaDoProvedorNovo>;

export const esquemaDaRemocao = z.object({
  identificador: z.string().trim().regex(FORMATO_DO_IDENTIFICADOR, "Provedor inválido."),
});
