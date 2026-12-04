// Cálculos do Dashboard de Produção — funções puras, sem Supabase.
//
// "Produzido no período" = OP CONCLUÍDA cuja data de conclusão cai no período
// (mesma regra dos indicadores: o volume conta na conclusão). A data é a de
// entrega do Tiny (data_conclusao) e, sem ela, o carimbo concluida_em.
//
// Valor = o dos pedidos de venda: qtd × valor unitário dos itens da OP, que
// são cópia dos itens do pedido. OP sem itens cai no total de produtos do
// pedido. Cada item vai para a sua linha (cadeiras/móveis), então um pedido
// misto divide o valor entre as duas.

import {
  linhaDoItem,
  linhasDaEscolha,
  linhasDaOrdem,
  type ItemParaLinha,
  type Linha,
  type LinhaManual,
} from '@/lib/producao/linha-ordem'

export type ItemDash = ItemParaLinha & {
  qtd_planejada: number | null
  qtd_produzida: number | null
  qtd_perdida: number | null
  valor_unitario: number | null
  producao_produtos: (ItemParaLinha['producao_produtos'] & { nome?: string | null }) | null
}

export type OrdemDash = {
  id: number
  numero: string
  status: string
  produto: string | null
  data_prevista: string | null
  data_conclusao: string | null
  concluida_em: string | null
  linha?: LinhaManual
  producao_tipos_produto: { nome: string } | null
  pedidos: {
    cliente_nome: string | null
    tiny_numero: string | null
    valor_produtos: number | null
    valor_total: number | null
  } | null
  producao_ordem_itens: ItemDash[] | null
}

export type LinhaOuOutra = Linha | 'outros'

export type Periodo = { de: string; ate: string } // YYYY-MM-DD, inclusivo

const n = (v: unknown) => Number(v) || 0

/* ---------------------------------------------------------------- datas */

export function hojeISO(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
}

export function somarDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + dias)
  return d.toISOString().slice(0, 10)
}

function diaLocal(valor: string | null): string | null {
  if (!valor) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(valor)) return valor
  const d = new Date(valor)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
}

export function diaDeConclusao(o: OrdemDash): string | null {
  return diaLocal(o.data_conclusao) ?? diaLocal(o.concluida_em)
}

/* ---------------------------------------------------------------- valores */

export function quantidadeItem(i: ItemDash): number {
  // Produzido apontado; sem apontamento (OP concluída pelo Tiny), o planejado
  const produzida = n(i.qtd_produzida)
  return produzida > 0 ? produzida : Math.max(n(i.qtd_planejada) - n(i.qtd_perdida), 0)
}

export function valorDaOrdem(o: {
  producao_ordem_itens: { qtd_planejada?: number | null; valor_unitario?: number | null }[] | null
  pedidos: { valor_produtos?: number | null; valor_total?: number | null } | null
}): number {
  const itens = o.producao_ordem_itens || []
  const pelosItens = itens.reduce((s, i) => s + n(i.qtd_planejada) * n(i.valor_unitario), 0)
  if (pelosItens > 0) return pelosItens
  return n(o.pedidos?.valor_produtos) || n(o.pedidos?.valor_total)
}

/* ------------------------------------------------- partes por linha */

export type Parte = {
  linha: LinhaOuOutra
  quantidade: number
  valor: number
  produto: string
}

// Quebra a OP em partes (uma por item), cada uma com a sua linha.
export function partesDaOrdem(o: OrdemDash): Parte[] {
  const manual = linhasDaEscolha(o.linha)
  const daOrdem = linhasDaOrdem(o)
  // linha única da OP: vale para item que não se classifica sozinho
  const unica: Linha | null = daOrdem.size === 1 ? [...daOrdem][0] : null
  const itens = o.producao_ordem_itens || []

  if (itens.length === 0) {
    return [{
      linha: unica ?? 'outros',
      quantidade: 1,
      valor: valorDaOrdem(o),
      produto: o.produto || 'Sem descrição',
    }]
  }

  return itens.map((i) => {
    // Transferência manual para uma linha só manda em todos os itens
    let linha: LinhaOuOutra
    if (manual && manual.size === 1) linha = [...manual][0]
    else linha = linhaDoItem(i) ?? unica ?? 'outros'
    return {
      linha,
      quantidade: quantidadeItem(i),
      valor: n(i.qtd_planejada) * n(i.valor_unitario),
      produto: i.producao_produtos?.nome || i.descricao || o.produto || 'Sem descrição',
    }
  })
}

/* ------------------------------------------------- produção no período */

export type Totais = { quantidade: number; valor: number; ordens: number }
const zero = (): Totais => ({ quantidade: 0, valor: 0, ordens: 0 })

export type Granularidade = 'dia' | 'semana' | 'mes'

export type PontoSerie = { chave: string; rotulo: string; cadeiras: number; moveis: number; outros: number }

export type ResumoProducao = {
  porLinha: Record<LinhaOuOutra, Totais>
  total: Totais
  serie: PontoSerie[]
  granularidade: Granularidade
  topProdutos: { produto: string; linha: LinhaOuOutra; quantidade: number; valor: number }[]
  concluidas: OrdemDash[]
}

export function granularidadePara(p: Periodo): Granularidade {
  const dias = (Date.parse(p.ate) - Date.parse(p.de)) / 86_400_000 + 1
  if (dias <= 45) return 'dia'
  if (dias <= 190) return 'semana'
  return 'mes'
}

const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

function balde(dia: string, g: Granularidade): { chave: string; rotulo: string } {
  const [a, m, d] = dia.split('-')
  if (g === 'mes') return { chave: `${a}-${m}`, rotulo: `${MESES[Number(m) - 1]}/${a.slice(2)}` }
  if (g === 'semana') {
    // semana começa na segunda
    const dt = new Date(`${dia}T12:00:00Z`)
    const recuo = (dt.getUTCDay() + 6) % 7
    const seg = somarDias(dia, -recuo)
    const [, sm, sd] = seg.split('-')
    return { chave: seg, rotulo: `${sd}/${sm}` }
  }
  return { chave: dia, rotulo: `${d}/${m}` }
}

// Todos os baldes do período, inclusive os vazios — eixo sem buracos
function baldesDoPeriodo(p: Periodo, g: Granularidade): PontoSerie[] {
  const vistos = new Map<string, PontoSerie>()
  for (let dia = p.de; dia <= p.ate; dia = somarDias(dia, 1)) {
    const b = balde(dia, g)
    if (!vistos.has(b.chave)) vistos.set(b.chave, { ...b, cadeiras: 0, moveis: 0, outros: 0 })
  }
  return [...vistos.values()]
}

export function resumirProducao(
  ordens: OrdemDash[],
  p: Periodo,
  medida: 'valor' | 'quantidade'
): ResumoProducao {
  const g = granularidadePara(p)
  const porLinha: Record<LinhaOuOutra, Totais> = { cadeiras: zero(), moveis: zero(), outros: zero() }
  const total = zero()
  const serie = baldesDoPeriodo(p, g)
  const porChave = new Map(serie.map((s) => [s.chave, s]))
  const produtos = new Map<string, { produto: string; linha: LinhaOuOutra; quantidade: number; valor: number }>()
  const concluidas: OrdemDash[] = []

  for (const o of ordens) {
    if (o.status !== 'CONCLUIDO') continue
    const dia = diaDeConclusao(o)
    if (!dia || dia < p.de || dia > p.ate) continue
    concluidas.push(o)
    total.ordens++

    const partes = partesDaOrdem(o)
    const linhasDaOP = new Set(partes.map((x) => x.linha))
    linhasDaOP.forEach((l) => porLinha[l].ordens++)

    const ponto = porChave.get(balde(dia, g).chave)
    for (const parte of partes) {
      porLinha[parte.linha].quantidade += parte.quantidade
      porLinha[parte.linha].valor += parte.valor
      total.quantidade += parte.quantidade
      total.valor += parte.valor
      if (ponto) ponto[parte.linha] += medida === 'valor' ? parte.valor : parte.quantidade

      const chave = `${parte.linha}|${parte.produto}`
      const acc = produtos.get(chave) || { produto: parte.produto, linha: parte.linha, quantidade: 0, valor: 0 }
      acc.quantidade += parte.quantidade
      acc.valor += parte.valor
      produtos.set(chave, acc)
    }
  }

  const topProdutos = [...produtos.values()]
    .sort((a, b) => (medida === 'valor' ? b.valor - a.valor : b.quantidade - a.quantidade))
    .slice(0, 8)

  concluidas.sort((a, b) => (diaDeConclusao(b) || '').localeCompare(diaDeConclusao(a) || ''))
  return { porLinha, total, serie, granularidade: g, topProdutos, concluidas }
}

/* ------------------------------------------------- carteira (em aberto) */

export const STATUS_ABERTOS = ['AGUARDANDO', 'EM_ANDAMENTO', 'QUALIDADE'] as const

export type Carteira = {
  porStatus: { status: string; ordens: number; valor: number }[]
  porLinha: Record<LinhaOuOutra, Totais>
  atrasadas: { ordens: number; valor: number }
  total: Totais
}

export function resumirCarteira(ordens: OrdemDash[], hoje: string): Carteira {
  const porStatus = new Map<string, { status: string; ordens: number; valor: number }>(
    STATUS_ABERTOS.map((s) => [s, { status: s, ordens: 0, valor: 0 }])
  )
  const porLinha: Record<LinhaOuOutra, Totais> = { cadeiras: zero(), moveis: zero(), outros: zero() }
  const atrasadas = { ordens: 0, valor: 0 }
  const total = zero()

  for (const o of ordens) {
    const s = porStatus.get(o.status)
    if (!s) continue
    const valor = valorDaOrdem(o)
    s.ordens++
    s.valor += valor
    total.ordens++
    total.valor += valor
    if (o.data_prevista && o.data_prevista < hoje) {
      atrasadas.ordens++
      atrasadas.valor += valor
    }
    const partes = partesDaOrdem(o)
    new Set(partes.map((x) => x.linha)).forEach((l) => porLinha[l].ordens++)
    for (const parte of partes) {
      porLinha[parte.linha].quantidade += parte.quantidade
      porLinha[parte.linha].valor += parte.valor
      total.quantidade += parte.quantidade
    }
  }

  return { porStatus: [...porStatus.values()], porLinha, atrasadas, total }
}
