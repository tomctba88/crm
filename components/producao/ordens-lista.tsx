'use client'

import { useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/browser-client'
import Link from 'next/link'
import { apenasOrdensDoTiny } from '@/lib/producao/origem-ordem'
import { fimDaOrdem, inicioDaOrdem } from '@/lib/producao/datas-ordem'
import { valorDaOrdem } from '@/lib/producao/dashboard'
import { linhasDaOrdem, type ItemParaLinha, type Linha, type LinhaManual } from '@/lib/producao/linha-ordem'

const NOME_LINHA: Record<Linha, string> = { cadeiras: 'OP Cadeiras', moveis: 'OP Móveis' }

const TITULO_LINHA: Record<Linha, string> = {
  cadeiras: 'Ordens de Produção · Cadeiras',
  moveis: 'Ordens de Produção · Móveis',
}

type Ordem = {
  id: number
  numero: string
  status: string
  produto: string | null
  responsavel: string | null
  data_prevista: string | null
  data_conclusao: string | null
  iniciada_em: string | null
  concluida_em: string | null
  created_at: string
  origem: string | null
  leads: { nome_cliente: string; nome_empresa: string | null } | null
  // OP vinda do Tiny não tem lead; o cliente vem pelo pedido
  pedidos: { cliente_nome: string | null; tiny_numero: string | null; data_pedido: string | null; valor_produtos: number | null; valor_total: number | null } | null
  producao_tipos_produto: { nome: string } | null
  producao_ordem_itens: (ItemParaLinha & { qtd_planejada: number | null; valor_unitario: number | null })[] | null
  // calculado no cliente a partir das categorias dos itens
  linha?: LinhaManual
  linhas: Set<Linha>
}

type ProgressoSync = {
  fase: 'ocioso' | 'lista' | 'detalhe'
  totalPaginas: number | null
  paginasVarridas: number
  pedidosNovos: number
  pedidosAtualizados: number
  ordensCriadas: number
  ordensAtualizadas: number
  erros: number
  pendentes: number
  concluido: boolean
  mensagem: string
}

const STATUS_COR: Record<string, string> = {
  AGUARDANDO: 'bg-amber-100 text-amber-800',
  EM_ANDAMENTO: 'bg-blue-100 text-blue-800',
  QUALIDADE: 'bg-purple-100 text-purple-800',
  CONCLUIDO: 'bg-green-100 text-green-800',
  CANCELADO: 'bg-red-100 text-red-800',
}

// Subabas da lista, na ordem em que a ordem caminha na fábrica.
// 'Todos' é o valor histórico do filtro — mantido para não mudar o
// comportamento de quem já usava a tela.
const ABAS: { valor: string; label: string }[] = [
  { valor: 'Todos', label: 'Todas' },
  { valor: 'AGUARDANDO', label: 'Aguardando' },
  { valor: 'EM_ANDAMENTO', label: 'Em andamento' },
  { valor: 'QUALIDADE', label: 'Qualidade' },
  { valor: 'CONCLUIDO', label: 'Concluídas' },
  { valor: 'CANCELADO', label: 'Canceladas' },
]

function formatDate(v: string | null) {
  if (!v) return '-'
  const [a, m, d] = v.slice(0, 10).split('-')
  return `${d}/${m}/${a}`
}

export default function OrdensLista({ linha }: { linha: Linha }) {
  const supabase = useMemo(() => createClient(), [])
  const [ordens, setOrdens] = useState<Ordem[]>([])
  const [loading, setLoading] = useState(true)
  const [busca, setBusca] = useState('')
  const [filtroStatus, setFiltroStatus] = useState('Todos')
  const [selecionadas, setSelecionadas] = useState<Set<number>>(new Set())
  const [excluindo, setExcluindo] = useState(false)
  const [transferindo, setTransferindo] = useState(false)
  const [colunaLinha, setColunaLinha] = useState(true)
  const [sincronizando, setSincronizando] = useState(false)
  const [progresso, setProgresso] = useState<ProgressoSync | null>(null)
  const [aviso, setAviso] = useState<{ tipo: 'ok' | 'erro'; texto: string } | null>(null)

  async function carregar() {
    const base = 'id,numero,status,produto,responsavel,data_prevista,data_conclusao,iniciada_em,concluida_em,created_at,origem,leads(nome_cliente,nome_empresa),pedidos(cliente_nome,tiny_numero,data_pedido,valor_produtos,valor_total),producao_tipos_produto(nome),producao_ordem_itens(descricao,qtd_planejada,valor_unitario,producao_produtos(categoria,producao_categorias(caminho)))'
    const comColuna = await apenasOrdensDoTiny(
      supabase.from('producao_ordens').select(`${base},linha`)
    ).order('id', { ascending: false })
    let data: unknown[] | null = comColuna.data
    let error = comColuna.error
    // Migration 20240017 ainda não rodada: a coluna linha não existe. A lista
    // segue no automático, só a transferência fica indisponível.
    const semColuna = !!error && /linha/.test(error.message)
    if (semColuna) {
      const semLinha = await apenasOrdensDoTiny(supabase.from('producao_ordens').select(base)).order('id', { ascending: false })
      data = semLinha.data
      error = semLinha.error
    }
    setColunaLinha(!semColuna)
    if (error) setAviso({ tipo: 'erro', texto: `Erro ao carregar ordens: ${error.message}` })
    const comLinha = ((data || []) as unknown as Ordem[]).map((o) => ({ ...o, linhas: linhasDaOrdem(o) }))
    // Sem linha identificada a OP aparece nas duas abas (marcada), para não sumir
    setOrdens(comLinha.filter((o) => o.linhas.size === 0 || o.linhas.has(linha)))
    setLoading(false)
  }

  // Transfere as selecionadas para a outra aba. A escolha fica gravada na OP
  // e vale no lugar do cálculo pela categoria.
  async function transferirSelecionadas() {
    const ids = [...selecionadas]
    if (ids.length === 0) return
    const destino: Linha = linha === 'cadeiras' ? 'moveis' : 'cadeiras'
    setTransferindo(true)
    setAviso(null)
    const { error } = await supabase
      .from('producao_ordens')
      .update({ linha: destino, updated_at: new Date().toISOString() })
      .in('id', ids)
    if (error) {
      setAviso({ tipo: 'erro', texto: `Erro ao transferir: ${error.message}` })
    } else {
      setAviso({ tipo: 'ok', texto: `${ids.length} ordem(ns) transferida(s) para ${NOME_LINHA[destino]}.` })
      setSelecionadas(new Set())
      await carregar()
    }
    setTransferindo(false)
  }

  useEffect(() => {
    carregar()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase, linha])

  function alternarSelecao(id: number) {
    setSelecionadas((atual) => {
      const nova = new Set(atual)
      if (nova.has(id)) nova.delete(id)
      else nova.add(id)
      return nova
    })
  }

  // Excluir é definitivo: leva junto etapas, itens e peças da ordem. Quando a
  // OP veio do Tiny, o pedido é marcado para não reabrir no próximo sync.
  async function excluirSelecionadas() {
    const ids = [...selecionadas]
    if (ids.length === 0) return
    if (!confirm(
      `Excluir ${ids.length} ordem(ns) de produção?\n\n` +
      'As etapas, os itens e os apontamentos ligados a elas são perdidos. ' +
      'Ordens vindas do Tiny não serão recriadas na próxima sincronização.'
    )) return

    setExcluindo(true)
    setAviso(null)
    try {
      const res = await fetch('/api/producao/ordens/excluir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      })
      const json = await res.json()
      if (json.error) throw new Error(json.error)
      setAviso({ tipo: json.bloqueadas?.length ? 'erro' : 'ok', texto: json.mensagem })
      setSelecionadas(new Set())
      await carregar()
    } catch (err) {
      setAviso({ tipo: 'erro', texto: `Erro ao excluir: ${(err as Error).message}` })
    } finally {
      setExcluindo(false)
    }
  }

  // Traz os pedidos do Tiny dos últimos 90 dias e gera uma OP para cada um.
  // O servidor avança o que cabe no tempo dele; repetimos até concluir.
  async function sincronizarDoTiny() {
    setSincronizando(true)
    setProgresso(null)
    setAviso(null)
    try {
      for (let volta = 0; volta < 200; volta++) {
        const res = await fetch('/api/producao/pedidos/sincronizar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        })
        const json = await res.json()
        if (json.error) throw new Error(json.error)
        setProgresso(json as ProgressoSync)
        if (json.concluido) {
          setAviso({ tipo: 'ok', texto: json.mensagem })
          break
        }
      }
    } catch (err) {
      setAviso({ tipo: 'erro', texto: `Erro ao sincronizar: ${(err as Error).message}` })
    } finally {
      setSincronizando(false)
      await carregar()
    }
  }

  const hoje = new Date().toISOString().slice(0, 10)

  // A busca é aplicada antes das abas, para que a contagem de cada aba
  // reflita o que a busca deixou na tela.
  const encontradas = useMemo(() => {
    if (!busca) return ordens
    const b = busca.toLowerCase()
    return ordens.filter((o) => {
      const cliente = (o.leads?.nome_cliente || o.pedidos?.cliente_nome || '').toLowerCase()
      const empresa = o.leads?.nome_empresa?.toLowerCase() || ''
      const numeroTiny = (o.pedidos?.tiny_numero || '').toLowerCase()
      return o.numero.toLowerCase().includes(b) || cliente.includes(b) || empresa.includes(b) ||
        numeroTiny.includes(b) || (o.produto || '').toLowerCase().includes(b)
    })
  }, [ordens, busca])

  const contagens = useMemo(() => {
    const c: Record<string, number> = { Todos: encontradas.length }
    for (const o of encontradas) c[o.status] = (c[o.status] || 0) + 1
    return c
  }, [encontradas])

  const filtradas = useMemo(
    () => (filtroStatus === 'Todos' ? encontradas : encontradas.filter((o) => o.status === filtroStatus)),
    [encontradas, filtroStatus]
  )

  const th = { padding: '11px 12px', textAlign: 'left' as const, borderBottom: '1px solid #e5e7eb', background: '#f9fafb', fontSize: '13px', fontWeight: 700 }
  const td = { padding: '11px 12px', borderBottom: '1px solid #f1f5f9', fontSize: '13px' }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-[#0b1733]">{TITULO_LINHA[linha]}</h1>
          <p className="text-sm text-slate-500">{loading ? 'Carregando...' : `${filtradas.length} ordem(s) exibida(s)`}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
        {selecionadas.size > 0 && colunaLinha && (
          <button
            onClick={transferirSelecionadas}
            disabled={transferindo}
            title="Move as ordens selecionadas para a outra aba"
            className="rounded-xl border border-blue-300 bg-blue-50 px-4 py-2 text-sm font-semibold text-[#1b4fd6] hover:bg-blue-100 disabled:opacity-50"
          >
            {transferindo ? 'Transferindo…' : `⇄ Transferir ${selecionadas.size} para ${linha === 'cadeiras' ? 'Móveis' : 'Cadeiras'}`}
          </button>
        )}
        {selecionadas.size > 0 && (
          <button
            onClick={excluirSelecionadas}
            disabled={excluindo}
            className="rounded-xl border border-red-300 bg-red-50 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50"
          >
            {excluindo ? 'Excluindo…' : `🗑 Excluir ${selecionadas.size} selecionada(s)`}
          </button>
        )}
        <button
          onClick={sincronizarDoTiny}
          disabled={sincronizando}
          title="Traz os pedidos dos últimos 90 dias do Tiny e abre uma OP para cada um"
          className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {sincronizando ? 'Sincronizando…' : '⟳ Sincronizar pedidos (Tiny)'}
        </button>
        </div>
      </div>

      {progresso && (
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
          <div className="font-semibold">
            {progresso.fase === 'lista'
              ? `Buscando pedidos no Tiny… página ${progresso.paginasVarridas} de ${progresso.totalPaginas ?? '?'}`
              : progresso.pendentes > 0
                ? `Trazendo pedidos e abrindo ordens… faltam ${progresso.pendentes}`
                : 'Sincronização concluída'}
          </div>
          <div className="mt-0.5 text-xs">
            {progresso.pedidosNovos} pedidos novos · {progresso.pedidosAtualizados} atualizados ·{' '}
            {progresso.ordensCriadas} ordens criadas · {progresso.ordensAtualizadas} ordens atualizadas
            {progresso.erros > 0 ? ` · ${progresso.erros} com erro` : ''}
          </div>
        </div>
      )}

      {aviso && (
        <div className={`rounded-xl border px-4 py-2 text-sm ${aviso.tipo === 'ok' ? 'border-green-200 bg-green-50 text-green-700' : 'border-red-200 bg-red-50 text-red-700'}`}>
          {aviso.texto}
        </div>
      )}

      {/* Subabas por status, como na listagem do Tiny */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200">
        {ABAS.map((aba) => {
          const ativa = filtroStatus === aba.valor
          const qtd = contagens[aba.valor] || 0
          return (
            <button
              key={aba.valor}
              onClick={() => {
                setFiltroStatus(aba.valor)
                // A exclusão em lote age sobre a seleção, que pode conter
                // ordens de outra aba — limpar evita apagar o que não está à vista.
                setSelecionadas(new Set())
              }}
              className={`-mb-px flex items-center gap-2 border-b-2 px-4 py-2 text-sm font-semibold transition-colors ${
                ativa
                  ? 'border-[#1b4fd6] text-[#1b4fd6]'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              {aba.label}
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-bold ${
                  ativa ? 'bg-blue-100 text-[#1b4fd6]' : 'bg-slate-100 text-slate-500'
                }`}
              >
                {qtd}
              </span>
            </button>
          )
        })}
      </div>

      <div className="flex flex-wrap gap-3">
        <input
          type="text"
          placeholder="Buscar por número, cliente, produto..."
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          className="rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500 w-full max-w-sm"
        />
      </div>

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: '900px' }}>
          <thead>
            <tr>
              <th style={{ ...th, width: 38 }}>
                <input
                  type="checkbox"
                  title="Selecionar todas as ordens exibidas"
                  checked={filtradas.length > 0 && filtradas.every((o) => selecionadas.has(o.id))}
                  onChange={(e) =>
                    setSelecionadas(e.target.checked ? new Set(filtradas.map((o) => o.id)) : new Set())
                  }
                />
              </th>
              {['Nº Ordem', 'Cliente', 'Produto', 'Responsável', 'Valor', 'Prazo', 'Início', 'Conclusão', 'Status', ''].map((h) => (
                <th key={h} style={th}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtradas.map((o) => {
              const lead = o.leads
              const atrasada = o.data_prevista && o.data_prevista < hoje && o.status !== 'CONCLUIDO' && o.status !== 'CANCELADO'
              return (
                <tr key={o.id} className={`hover:bg-slate-50 ${selecionadas.has(o.id) ? 'bg-blue-50' : ''}`}>
                  <td style={td}>
                    <input type="checkbox" checked={selecionadas.has(o.id)} onChange={() => alternarSelecao(o.id)} />
                  </td>
                  <td style={td}>
                    <span className="font-bold text-[#0b1733]">{o.numero}</span>
                    {o.origem === 'tiny' && (
                      <div className="text-xs text-slate-400">
                        Tiny{o.pedidos?.tiny_numero ? ` · pedido ${o.pedidos.tiny_numero}` : ''}
                      </div>
                    )}
                  </td>
                  <td style={td}>
                    <div className="font-medium">{lead?.nome_cliente || o.pedidos?.cliente_nome || '-'}</div>
                    {lead?.nome_empresa && <div className="text-xs text-slate-400">{lead.nome_empresa}</div>}
                  </td>
                  <td style={td}>
                    {o.produto || '-'}
                    {o.linha && (
                      <div className="text-xs text-blue-500" title="A aba desta ordem foi escolhida à mão; dá para voltar ao automático na tela da ordem">
                        transferida à mão
                      </div>
                    )}
                    {o.linhas.size === 2 && (
                      <div className="text-xs text-slate-400">
                        também em {linha === 'cadeiras' ? 'Móveis' : 'Cadeiras'}
                      </div>
                    )}
                    {o.linhas.size === 0 && (
                      <div className="text-xs text-amber-600" title="Os produtos desta ordem não têm categoria de cadeira nem de móvel — ela aparece nas duas abas">
                        linha não identificada
                      </div>
                    )}
                  </td>
                  <td style={td}>{o.responsavel || '-'}</td>
                  <td style={{ ...td, whiteSpace: 'nowrap', fontWeight: 600 }}>{valorDaOrdem(o) > 0 ? valorDaOrdem(o).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : '-'}</td>
                  <td style={td}>
                    <span className={atrasada ? 'font-semibold text-orange-600' : ''}>{formatDate(o.data_prevista)}</span>
                    {atrasada && <span className="ml-1 text-xs text-orange-500">⚠</span>}
                  </td>
                  <td style={td}>{inicioDaOrdem(o) || '-'}</td>
                  <td style={td}>
                    <span className={fimDaOrdem(o) ? 'font-semibold text-green-700' : ''}>{fimDaOrdem(o) || '-'}</span>
                  </td>
                  <td style={td}>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_COR[o.status] || 'bg-slate-100 text-slate-600'}`}>
                      {o.status.replace('_', ' ')}
                    </span>
                  </td>
                  <td style={td}>
                    <Link href={`/producao/ordens/${o.id}`} className="rounded-lg bg-[#0b1733] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1b4fd6] transition-colors">
                      Abrir
                    </Link>
                  </td>
                </tr>
              )
            })}
            {!loading && filtradas.length === 0 && (
              <tr><td colSpan={11} style={td} className="text-center text-slate-400">Nenhuma ordem encontrada.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
