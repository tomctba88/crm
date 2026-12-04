// Datas de início e fim de uma OP, como aparecem nas telas.
//
// Início = data do pedido no Tiny (decisão do usuário em 03/12/2026). Sem
//          pedido do Tiny, cai em iniciada_em: a primeira vez que a OP entrou
//          em andamento. Só exibição — iniciada_em continua sendo o carimbo
//          dos indicadores de tempo (fila × execução) e não é alterado.
// Fim    = só quando a OP está CONCLUÍDA. data_conclusao vem primeiro porque,
//          nas OPs do Tiny, é a data real de entrega do pedido; concluida_em é
//          o carimbo de quando alguém concluiu aqui.

export type DatasOrdem = {
  status: string
  iniciada_em?: string | null
  concluida_em?: string | null
  data_conclusao?: string | null
  // pedido de origem, quando a consulta traz (embed pedidos(data_pedido))
  pedidos?: { data_pedido?: string | null } | null
}

function dataBR(valor: string | null | undefined): string | null {
  if (!valor) return null
  // Só a data (DATE): sem fuso, para não andar um dia para trás
  if (/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
    const [a, m, d] = valor.split('-')
    return `${d}/${m}/${a}`
  }
  const dt = new Date(valor)
  if (Number.isNaN(dt.getTime())) return null
  return dt.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
}

export function inicioDaOrdem(o: DatasOrdem, dataPedido?: string | null): string | null {
  return dataBR(dataPedido ?? o.pedidos?.data_pedido) ?? dataBR(o.iniciada_em)
}

export function fimDaOrdem(o: DatasOrdem): string | null {
  if (o.status !== 'CONCLUIDO') return null
  return dataBR(o.data_conclusao) ?? dataBR(o.concluida_em)
}
