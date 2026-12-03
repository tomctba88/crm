// Numeração das Ordens de Produção.
//
// Por que não é count+1: producao_ordens.numero é UNIQUE e a contagem ignora
// buracos. Com 31 ordens indo de OP-0001 a OP-0034 (alguma foi excluída),
// count+1 dá OP-0032 — que já existe — e o insert morre com 23505. Era por
// isso que o sync gravava o pedido e não abria ordem nenhuma.
//
// Aqui o próximo número sai do MAIOR já usado, e quem insere tenta de novo se
// esbarrar numa corrida.

import type { SupabaseClient } from '@supabase/supabase-js'

const PREFIXO = 'OP-'

export async function proximoNumeroOrdem(admin: SupabaseClient): Promise<string> {
  const { data } = await admin
    .from('producao_ordens')
    .select('numero')
    .like('numero', `${PREFIXO}%`)

  let maior = 0
  for (const linha of data || []) {
    const n = Number(String((linha as { numero: string }).numero).slice(PREFIXO.length))
    if (Number.isFinite(n) && n > maior) maior = n
  }
  return PREFIXO + String(maior + 1).padStart(4, '0')
}

// Insere a ordem resolvendo o número na hora. Em caso de colisão (23505),
// recalcula e tenta de novo — duas execuções simultâneas do sync, por exemplo.
export async function inserirOrdemComNumero(
  admin: SupabaseClient,
  dados: Record<string, unknown>,
  tentativas = 5
): Promise<{ id: number }> {
  let ultimoErro = 'erro desconhecido'

  for (let i = 0; i < tentativas; i++) {
    const numero = await proximoNumeroOrdem(admin)
    const { data, error } = await admin
      .from('producao_ordens')
      .insert({ ...dados, numero })
      .select('id')
      .single()

    if (!error && data) return data as { id: number }

    ultimoErro = error?.message ?? ultimoErro
    if (error?.code !== '23505') break // só colisão de número merece nova tentativa
  }

  throw new Error(`não foi possível numerar a ordem: ${ultimoErro}`)
}
