// Cria a Ordem de Produção a partir de um PEDIDO (sem pós-venda).
//
// A OP do CRM nasce em criarOrdemProducao(), que é ancorada no pos_venda_id.
// Pedido vindo do Tiny não tem pós-venda, então aqui a âncora é o pedido_id —
// mesmo resultado (OP + itens + etapas do tipo), outra chave de idempotência.
// Aquele caminho fica intocado.

import type { SupabaseClient } from '@supabase/supabase-js'
import { matchTipoProduto } from '@/lib/producao/criar-ordem'
import { inserirOrdemComNumero } from '@/lib/producao/numero-ordem'

type ItemPedido = {
  id: number
  produto_id: number | null
  descricao: string | null
  quantidade: number
  valor_unitario: number
}

export async function criarOrdemDoPedido(
  admin: SupabaseClient,
  pedidoId: number,
  descricaoProduto: string | null,
  dataPrevista: string | null,
  // Status vem da situação do pedido no Tiny: venda já entregue nasce
  // CONCLUIDA, não na fila de produção.
  status = 'AGUARDANDO',
  dataConclusao: string | null = null
): Promise<{ id: number }> {
  // Idempotência pelo pedido: rodar o sync de novo não cria OP repetida.
  const { data: existente } = await admin
    .from('producao_ordens')
    .select('id')
    .eq('pedido_id', pedidoId)
    .limit(1)
    .maybeSingle()

  if (existente) return existente as { id: number }

  const { data: tipos } = await admin
    .from('producao_tipos_produto')
    .select('id, nome')
    .eq('ativo', true)

  const tipoProdutoId = matchTipoProduto(descricaoProduto, tipos || [])

  // Numeração vem de inserirOrdemComNumero: o maior número já usado + 1, com
  // nova tentativa em caso de colisão. Lança se não conseguir — quem chama
  // precisa saber que a ordem não foi aberta.
  const agora = new Date().toISOString()
  const ordem = await inserirOrdemComNumero(admin, {
    pedido_id: pedidoId,
    pos_venda_id: null,
    tipo_produto_id: tipoProdutoId,
    status,
    status_sync: status,
    data_conclusao: status === 'CONCLUIDO' ? dataConclusao : null,
    // Nasce em andamento → começou agora. Concluída no Tiny sem data de
    // início conhecida fica sem início, em vez de inventar uma.
    iniciada_em: status === 'EM_ANDAMENTO' ? agora : null,
    produto: descricaoProduto,
    data_prevista: dataPrevista,
    origem: 'tiny',
    created_at: agora,
    updated_at: agora,
  })

  // Itens da OP = itens do pedido (base do volume, da curva ABC e do refugo)
  const { data: itens } = await admin
    .from('pedido_itens')
    .select('id, produto_id, descricao, quantidade, valor_unitario')
    .eq('pedido_id', pedidoId)

  const lista = (itens || []) as ItemPedido[]
  if (lista.length > 0) {
    const produtoIds = lista.map((i) => i.produto_id).filter(Boolean) as number[]
    const { data: produtos } = produtoIds.length
      ? await admin.from('producao_produtos').select('id, nome, preco_custo').in('id', produtoIds)
      : { data: [] }
    const porProduto = new Map(
      (produtos || []).map((p) => [(p as { id: number }).id, p as { nome: string; preco_custo: number | null }])
    )

    await admin.from('producao_ordem_itens').insert(
      lista.map((i) => ({
        ordem_id: ordem.id,
        pedido_item_id: i.id,
        produto_id: i.produto_id,
        descricao: i.descricao || (i.produto_id ? porProduto.get(i.produto_id)?.nome : null) || descricaoProduto,
        qtd_planejada: i.quantidade,
        valor_unitario: i.valor_unitario,
        custo_unitario: (i.produto_id ? porProduto.get(i.produto_id)?.preco_custo : 0) || 0,
      }))
    )
  }

  // Etapas: cópia dos processos padrão do tipo, como na OP do CRM
  if (tipoProdutoId) {
    const { data: processos } = await admin
      .from('producao_processos')
      .select('nome, sequencia')
      .eq('tipo_produto_id', tipoProdutoId)
      .eq('ativo', true)
      .order('sequencia')

    if (processos && processos.length > 0) {
      await admin.from('producao_etapas').insert(
        processos.map((p) => ({
          ordem_id: ordem.id,
          nome: (p as { nome: string }).nome,
          sequencia: (p as { sequencia: number }).sequencia,
          status: 'PENDENTE',
          created_at: agora,
          updated_at: agora,
        }))
      )
    }
  }

  return ordem as { id: number }
}
