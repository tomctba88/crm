// Datas de início e fim de uma OP, como aparecem nas telas.
//
// Início = iniciada_em: a primeira vez que a OP entrou em andamento (pela
//          etapa, pelo botão de status ou pelo sync do Tiny).
// Fim    = só quando a OP está CONCLUÍDA. data_conclusao vem primeiro porque,
//          nas OPs do Tiny, é a data real de entrega do pedido; concluida_em é
//          o carimbo de quando alguém concluiu aqui.

export type DatasOrdem = {
  status: string
  iniciada_em?: string | null
  concluida_em?: string | null
  data_conclusao?: string | null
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

export function inicioDaOrdem(o: DatasOrdem): string | null {
  return dataBR(o.iniciada_em)
}

export function fimDaOrdem(o: DatasOrdem): string | null {
  if (o.status !== 'CONCLUIDO') return null
  return dataBR(o.data_conclusao) ?? dataBR(o.concluida_em)
}
