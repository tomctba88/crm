'use client'

import { useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/browser-client'
import Link from 'next/link'

type Ordem = {
  id: number
  numero: string
  status: string
  produto: string | null
  responsavel: string | null
  data_prevista: string | null
  data_conclusao: string | null
  created_at: string
  origem: string | null
  leads: { nome_cliente: string; nome_empresa: string | null } | null
  // OP vinda do Tiny não tem lead; o cliente vem pelo pedido
  pedidos: { cliente_nome: string | null; tiny_numero: string | null } | null
}

type ProgressoSync = {
  fase: 'ocioso' | 'lista' | 'detalhe'
  totalPaginas: number | null
  paginasVarridas: number
  pedidosNovos: number
  pedidosAtualizados: number
  ordensCriadas: number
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

const STATUS_LISTA = ['Todos', 'AGUARDANDO', 'EM_ANDAMENTO', 'QUALIDADE', 'CONCLUIDO', 'CANCELADO']

function formatDate(v: string | null) {
  if (!v) return '-'
  const [a, m, d] = v.slice(0, 10).split('-')
  return `${d}/${m}/${a}`
}

export default function OrdensPage() {
  const supabase = useMemo(() => createClient(), [])
  const [ordens, setOrdens] = useState<Ordem[]>([])
  const [loading, setLoading] = useState(true)
  const [busca, setBusca] = useState('')
  const [filtroStatus, setFiltroStatus] = useState('Todos')
  const [sincronizando, setSincronizando] = useState(false)
  const [progresso, setProgresso] = useState<ProgressoSync | null>(null)
  const [aviso, setAviso] = useState<{ tipo: 'ok' | 'erro'; texto: string } | null>(null)

  async function carregar() {
    const { data } = await supabase
      .from('producao_ordens')
      .select('id,numero,status,produto,responsavel,data_prevista,data_conclusao,created_at,origem,leads(nome_cliente,nome_empresa),pedidos(cliente_nome,tiny_numero)')
      .order('id', { ascending: false })
    setOrdens((data || []) as unknown as Ordem[])
    setLoading(false)
  }

  useEffect(() => {
    carregar()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase])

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

  const filtradas = useMemo(() => {
    return ordens.filter((o) => {
      if (filtroStatus !== 'Todos' && o.status !== filtroStatus) return false
      if (busca) {
        const b = busca.toLowerCase()
        const cliente = (o.leads?.nome_cliente || o.pedidos?.cliente_nome || '').toLowerCase()
        const empresa = o.leads?.nome_empresa?.toLowerCase() || ''
        const numeroTiny = (o.pedidos?.tiny_numero || '').toLowerCase()
        if (!o.numero.toLowerCase().includes(b) && !cliente.includes(b) && !empresa.includes(b) && !numeroTiny.includes(b) && !(o.produto || '').toLowerCase().includes(b)) return false
      }
      return true
    })
  }, [ordens, busca, filtroStatus])

  const th = { padding: '11px 12px', textAlign: 'left' as const, borderBottom: '1px solid #e5e7eb', background: '#f9fafb', fontSize: '13px', fontWeight: 700 }
  const td = { padding: '11px 12px', borderBottom: '1px solid #f1f5f9', fontSize: '13px' }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-[#0b1733]">Ordens de Produção</h1>
          <p className="text-sm text-slate-500">{loading ? 'Carregando...' : `${filtradas.length} ordem(s) exibida(s)`}</p>
        </div>
        <button
          onClick={sincronizarDoTiny}
          disabled={sincronizando}
          title="Traz os pedidos dos últimos 90 dias do Tiny e abre uma OP para cada um"
          className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {sincronizando ? 'Sincronizando…' : '⟳ Sincronizar pedidos (Tiny)'}
        </button>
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
            {progresso.ordensCriadas} ordens criadas
            {progresso.erros > 0 ? ` · ${progresso.erros} com erro` : ''}
          </div>
        </div>
      )}

      {aviso && (
        <div className={`rounded-xl border px-4 py-2 text-sm ${aviso.tipo === 'ok' ? 'border-green-200 bg-green-50 text-green-700' : 'border-red-200 bg-red-50 text-red-700'}`}>
          {aviso.texto}
        </div>
      )}

      <div className="flex flex-wrap gap-3">
        <input
          type="text"
          placeholder="Buscar por número, cliente, produto..."
          value={busca}
          onChange={(e) => setBusca(e.target.value)}
          className="rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500 w-full max-w-sm"
        />
        <select
          value={filtroStatus}
          onChange={(e) => setFiltroStatus(e.target.value)}
          className="rounded-xl border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500"
        >
          {STATUS_LISTA.map((s) => <option key={s}>{s}</option>)}
        </select>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
        <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: '700px' }}>
          <thead>
            <tr>
              {['Nº Ordem', 'Cliente', 'Produto', 'Responsável', 'Prazo', 'Status', ''].map((h) => (
                <th key={h} style={th}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filtradas.map((o) => {
              const lead = o.leads
              const atrasada = o.data_prevista && o.data_prevista < hoje && o.status !== 'CONCLUIDO' && o.status !== 'CANCELADO'
              return (
                <tr key={o.id} className="hover:bg-slate-50">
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
                  <td style={td}>{o.produto || '-'}</td>
                  <td style={td}>{o.responsavel || '-'}</td>
                  <td style={td}>
                    <span className={atrasada ? 'font-semibold text-orange-600' : ''}>{formatDate(o.data_prevista)}</span>
                    {atrasada && <span className="ml-1 text-xs text-orange-500">⚠</span>}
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
              <tr><td colSpan={7} style={td} className="text-center text-slate-400">Nenhuma ordem encontrada.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
