import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server-client'

// POST /api/producao/ordens/excluir  { ids: number[] }
//
// Exclui ordens de produção. Duas coisas que não são óbvias:
//
// 1. OP com movimentação de estoque NÃO é excluída. As tabelas de movimento
//    apontam para a ordem sem ON DELETE, então o banco recusaria de qualquer
//    jeito — mas preferimos recusar com explicação. Baixa de estoque é
//    histórico, não se apaga junto com a ordem.
// 2. Se a OP veio de um pedido do Tiny, o pedido é marcado com gerar_op=false,
//    senão a próxima sincronização abriria a ordem de novo.
export async function POST(req: Request) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 })

    const body = await req.json().catch(() => ({}))
    const ids = Array.isArray(body?.ids)
      ? body.ids.map((n: unknown) => Number(n)).filter((n: number) => Number.isInteger(n) && n > 0)
      : []

    if (ids.length === 0) {
      return NextResponse.json({ error: 'Nenhuma ordem informada.' }, { status: 400 })
    }

    const admin = createAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )

    const { data: ordens, error: erroBusca } = await admin
      .from('producao_ordens')
      .select('id, numero, pedido_id')
      .in('id', ids)
    if (erroBusca) return NextResponse.json({ error: erroBusca.message }, { status: 400 })
    if (!ordens || ordens.length === 0) {
      return NextResponse.json({ error: 'Ordem não encontrada.' }, { status: 404 })
    }

    // Quais têm movimentação de estoque (de insumo ou de produto)
    const comMovimento = new Set<number>()
    for (const tabela of ['producao_movimentos_estoque', 'producao_movimentos_produto']) {
      const { data } = await admin.from(tabela).select('ordem_id').in('ordem_id', ids)
      for (const m of data || []) {
        const oid = (m as { ordem_id: number | null }).ordem_id
        if (oid) comMovimento.add(oid)
      }
    }

    const podem = ordens.filter((o) => !comMovimento.has((o as { id: number }).id))
    const bloqueadas = ordens
      .filter((o) => comMovimento.has((o as { id: number }).id))
      .map((o) => (o as { numero: string }).numero)

    let excluidas = 0
    if (podem.length > 0) {
      const idsPodem = podem.map((o) => (o as { id: number }).id)

      // Pedido do Tiny não deve reabrir a ordem no próximo sync
      const pedidoIds = podem
        .map((o) => (o as { pedido_id: number | null }).pedido_id)
        .filter((p): p is number => typeof p === 'number')
      if (pedidoIds.length > 0) {
        await admin.from('pedidos').update({ gerar_op: false }).in('id', pedidoIds)
      }

      const { error } = await admin.from('producao_ordens').delete().in('id', idsPodem)
      if (error) return NextResponse.json({ error: error.message }, { status: 400 })
      excluidas = idsPodem.length
    }

    return NextResponse.json({
      excluidas,
      bloqueadas,
      mensagem: bloqueadas.length > 0
        ? `${excluidas} ordem(ns) excluída(s). ${bloqueadas.length} mantida(s) por ter movimentação de estoque: ${bloqueadas.join(', ')}.`
        : `${excluidas} ordem(ns) excluída(s).`,
    })
  } catch (e) {
    console.error('ERRO excluir ordens:', e)
    return NextResponse.json({ error: 'Erro interno.' }, { status: 500 })
  }
}
