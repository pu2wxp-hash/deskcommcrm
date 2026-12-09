import type { BaldeDaPorta } from "../assinaturas/_porta";

/**
 * O balde de consultas da confirmação de celular: próprio, 60 por minuto, para a
 * conferência em lote do sistema integrado não gastar o limite da consulta de
 * assinaturas (nem o contrário). A porta é a mesma da consulta de assinaturas, e
 * desligar a chave lá desliga também esta.
 */
export const BALDE_DO_CELULAR: BaldeDaPorta = { nome: "parceiro_celular:consultas", porMinuto: 60 };
