'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import {
  Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import { createClient } from '@/lib/supabase/browser-client'
import { apenasOrdensDoTiny } from '@/lib/producao/origem-ordem'
import {
  diaDeConclusao, hojeISO, resumirCarteira, resumirProducao, somarDias, valorDaOrdem,
  partesDaOrdem, type LinhaOuOutra, type OrdemDash, type Periodo,
} from '@/lib/producao/dashboard'

type AlertaEstoque = {
  insumo_id: number; quantidade_atual: number; ponto_reposicao: number
  producao_insumos: { nome: string; unidade: string } | null
}

/* ------------------------------------------------------------ cores */
// Séries validadas com o validador do skill de dataviz (CVD ΔE 26.6).
// Laranja fica abaixo de 3:1 no branco → rótulos visíveis + tabela.
const COR: Record<LinhaOuOutra, string> = { cadeiras: '#257de0', moveis: '#f47230', outros: '#9ca3af' }
const NOME: Record<LinhaOuOutra, string> = { cadeiras: 'Cadeiras', moveis: 'Móveis', outros: 'Sem linha' }
const NOME_STATUS: Record<string, string> = { AGUARDANDO: 'Aguardando', EM_ANDAMENTO: 'Em andamento', QUALIDADE: 'Qualidade' }

const brl = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 })
const brlCurto = (v: number) =>
  v >= 1_000_000 ? `R$ ${(v / 1_000_000).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`
    : v >= 1_000 ? `R$ ${(v / 1_000).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} mil`
      : brl(v)
const qtd = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 0 })
const dataBR = (iso: string | null) => (iso ? iso.split('-').reverse().join('/') : '-')

/* ------------------------------------------------------------ período */
type Preset = 'mes_atual' | 'mes_anterior' | '30d' | '90d' | 'mes' | 'custom'
const PRESETS: { valor: Preset; label: string }[] = [
  { valor: 'mes_atual', label: 'Este mês' },
  { valor: 'mes_anterior', label: 'Mês anterior' },
  { valor: '30d', label: 'Últimos 30 dias' },
  { valor: '90d', label: 'Últimos 90 dias' },
  { valor: 'mes', label: 'Escolher mês' },
  { valor: 'custom', label: 'Personalizado' },
]

function ultimoDiaDoMes(anoMes: string): string {
  const [a, m] = anoMes.split('-').map(Number)
  return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10)
}

function periodoDo(preset: Preset, mes: string, de: string, ate: string): Periodo {
  const hoje = hojeISO()
  const mesAtual = hoje.slice(0, 7)
  switch (preset) {
    case 'mes_atual': return { de: `${mesAtual}-01`, ate: hoje }
    case 'mes_anterior': {
      const anterior = somarDias(`${mesAtual}-01`, -1).slice(0, 7)
      return { de: `${anterior}-01`, ate: ultimoDiaDoMes(anterior) }
    }
    case '30d': return { de: somarDias(hoje, -29), ate: hoje }
    case '90d': return { de: somarDias(hoje, -89), ate: hoje }
    case 'mes': return { de: `${mes}-01`, ate: ultimoDiaDoMes(mes) }
    case 'custom': return de && ate && de <= ate ? { de, ate } : { de: `${mesAtual}-01`, ate: hoje }
  }
}

/* ------------------------------------------------------------ página */
export default function ProducaoDashboard() {
  const supabase = useMemo(() => createClient(), [])
  const [ordens, setOrdens] = useState<OrdemDash[]>([])
  const [alertas, setAlertas] = useState<AlertaEstoque[]>([])
  const [loading, setLoading] = useState(true)
  const [erro, setErro] = useState('')

  const [preset, setPreset] = useState<Preset>('mes_atual')
  const [mes, setMes] = useState(hojeISO().slice(0, 7))
  const [de, setDe] = useState(somarDias(hojeISO(), -29))
  const [ate, setAte] = useState(hojeISO())
  const [medida, setMedida] = useState<'valor' | 'quantidade'>('valor')
  const [verTabela, setVerTabela] = useState(false)

  useEffect(() => {
    async function carregar() {
      const [o, estoque] = await Promise.all([
        apenasOrdensDoTiny(
          supabase.from('producao_ordens').select(
            'id,numero,status,produto,data_prevista,data_conclusao,concluida_em,linha,' +
            'producao_tipos_produto(nome),' +
            'pedidos(cliente_nome,tiny_numero,valor_produtos,valor_total),' +
            'producao_ordem_itens(descricao,qtd_planejada,qtd_produzida,qtd_perdida,valor_unitario,' +
            'producao_produtos(nome,categoria,producao_categorias(caminho)))'
          )
        ).order('id', { ascending: false }),
        supabase
          .from('producao_estoque_insumos')
          .select('insumo_id,quantidade_atual,ponto_reposicao,producao_insumos(nome,unidade)'),
      ])
      if (o.error) setErro(o.error.message)
      setOrdens((o.data || []) as unknown as OrdemDash[])
      setAlertas(
        ((estoque.data || []) as unknown as AlertaEstoque[])
          .filter((e) => Number(e.quantidade_atual) < Number(e.ponto_reposicao))
      )
      setLoading(false)
    }
    carregar()
  }, [supabase])

  const periodo = useMemo(() => periodoDo(preset, mes, de, ate), [preset, mes, de, ate])
  const producao = useMemo(() => resumirProducao(ordens, periodo, medida), [ordens, periodo, medida])
  const carteira = useMemo(() => resumirCarteira(ordens, hojeISO()), [ordens])
  const temOutros = producao.porLinha.outros.ordens > 0

  const card = 'rounded-2xl border border-slate-200 bg-white p-5 shadow-sm'
  const fmtMedida = (v: number) => (medida === 'valor' ? brl(v) : `${qtd(v)} un.`)

  return (
    <div className="space-y-5">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-[#0b1733]">Dashboard de Produção</h1>
          <p className="text-sm text-slate-500">
            Produção de {dataBR(periodo.de)} a {dataBR(periodo.ate)} · valores dos pedidos de venda
          </p>
        </div>
      </div>

      {/* Filtros — uma linha, acima de tudo, valem para a página inteira */}
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 shadow-sm">
        <div className="flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
          {PRESETS.map((p) => (
            <button
              key={p.valor}
              onClick={() => setPreset(p.valor)}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${
                preset === p.valor ? 'bg-white text-[#0b1733] shadow-sm' : 'text-slate-500 hover:text-slate-800'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        {preset === 'mes' && (
          <input type="month" value={mes} max={hojeISO().slice(0, 7)} onChange={(e) => e.target.value && setMes(e.target.value)}
            className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-blue-500" />
        )}
        {preset === 'custom' && (
          <div className="flex items-center gap-1.5 text-sm text-slate-500">
            <input type="date" value={de} onChange={(e) => setDe(e.target.value)}
              className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-blue-500" />
            até
            <input type="date" value={ate} onChange={(e) => setAte(e.target.value)}
              className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm outline-none focus:border-blue-500" />
          </div>
        )}
        <div className="ml-auto flex gap-1 rounded-xl bg-slate-100 p-1">
          {(['valor', 'quantidade'] as const).map((m) => (
            <button key={m} onClick={() => setMedida(m)}
              className={`rounded-lg px-3 py-1.5 text-sm font-semibold transition-colors ${
                medida === m ? 'bg-white text-[#0b1733] shadow-sm' : 'text-slate-500 hover:text-slate-800'
              }`}>
              {m === 'valor' ? 'R$ Valor' : 'Unidades'}
            </button>
          ))}
        </div>
      </div>

      {erro && <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">Erro ao carregar: {erro}</div>}

      <div className={`space-y-5 transition-opacity ${loading ? 'opacity-50' : ''}`}>
        {/* KPIs do período */}
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          {(['cadeiras', 'moveis'] as const).map((l) => {
            const t = producao.porLinha[l]
            const parcela = producao.total.valor > 0 ? Math.round((t.valor / producao.total.valor) * 100) : 0
            return (
              <div key={l} className={card}>
                <div className="flex items-center justify-between">
                  <p className="flex items-center gap-2 text-sm font-semibold text-slate-500">
                    <span className="h-2.5 w-2.5 rounded-sm" style={{ background: COR[l] }} />
                    {NOME[l]} produzidas
                  </p>
                  <span className="text-xs font-semibold text-slate-400">{parcela}% do valor</span>
                </div>
                <p className="mt-3 text-3xl font-black tracking-tight text-[#0b1733]">{brl(t.valor)}</p>
                <p className="mt-1 text-sm text-slate-500">
                  <span className="font-semibold text-slate-700">{qtd(t.quantidade)}</span> unidades ·{' '}
                  <span className="font-semibold text-slate-700">{t.ordens}</span> ordens
                </p>
              </div>
            )
          })}
          <div className={card}>
            <p className="text-sm font-semibold text-slate-500">Total produzido</p>
            <p className="mt-3 text-3xl font-black tracking-tight text-[#0b1733]">{brl(producao.total.valor)}</p>
            <p className="mt-1 text-sm text-slate-500">
              <span className="font-semibold text-slate-700">{producao.total.ordens}</span> ordens concluídas
              {temOutros && <> · {producao.porLinha.outros.ordens} sem linha</>}
            </p>
          </div>
          <div className={card}>
            <p className="text-sm font-semibold text-slate-500">Em produção agora</p>
            <p className="mt-3 text-3xl font-black tracking-tight text-[#0b1733]">{brl(carteira.total.valor)}</p>
            <p className="mt-1 text-sm text-slate-500">
              <span className="font-semibold text-slate-700">{carteira.total.ordens}</span> ordens abertas
              {carteira.atrasadas.ordens > 0 && (
                <> · <span className="font-semibold text-orange-600">⚠ {carteira.atrasadas.ordens} atrasadas</span></>
              )}
            </p>
          </div>
        </div>

        {/* Gráfico principal + carteira */}
        <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
          <div className={card}>
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-[#0b1733]">
                  Produzido por {producao.granularidade === 'dia' ? 'dia' : producao.granularidade === 'semana' ? 'semana' : 'mês'}
                </h2>
                <p className="text-xs text-slate-500">Ordens concluídas, pela data de conclusão · {medida === 'valor' ? 'R$' : 'unidades'}</p>
              </div>
              <div className="flex items-center gap-4">
                {/* legenda — identidade nunca só pela cor */}
                <div className="flex items-center gap-3 text-xs font-semibold text-slate-600">
                  {(['cadeiras', 'moveis', ...(temOutros ? ['outros' as const] : [])] as LinhaOuOutra[]).map((l) => (
                    <span key={l} className="flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-sm" style={{ background: COR[l] }} />
                      {NOME[l]}
                    </span>
                  ))}
                </div>
                <button onClick={() => setVerTabela((v) => !v)} className="text-xs font-semibold text-[#1b4fd6] hover:underline">
                  {verTabela ? 'Ver gráfico' : 'Ver tabela'}
                </button>
              </div>
            </div>

            {verTabela ? (
              <div className="max-h-72 overflow-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-white text-left text-xs text-slate-500">
                    <tr><th className="py-1.5">Período</th><th>Cadeiras</th><th>Móveis</th>{temOutros && <th>Sem linha</th>}</tr>
                  </thead>
                  <tbody>
                    {producao.serie.map((s) => (
                      <tr key={s.chave} className="border-t border-slate-100">
                        <td className="py-1.5 text-slate-600">{s.rotulo}</td>
                        <td className="font-semibold">{fmtMedida(s.cadeiras)}</td>
                        <td className="font-semibold">{fmtMedida(s.moveis)}</td>
                        {temOutros && <td>{fmtMedida(s.outros)}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="h-72">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={producao.serie} barGap={2} barCategoryGap="22%" margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke="#eef0f3" />
                    <XAxis dataKey="rotulo" tickLine={false} axisLine={{ stroke: '#e5e7eb' }}
                      tick={{ fontSize: 11, fill: '#6b7280' }} interval="preserveStartEnd" minTickGap={12} />
                    <YAxis tickLine={false} axisLine={false} width={64} tick={{ fontSize: 11, fill: '#6b7280' }}
                      tickFormatter={(v: number) => (medida === 'valor' ? brlCurto(v) : qtd(v))} />
                    <Tooltip
                      cursor={{ fill: 'rgba(15, 23, 42, 0.04)' }}
                      content={({ active, payload, label }) => {
                        if (!active || !payload?.length) return null
                        return (
                          <div className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs shadow-lg">
                            <div className="mb-1 font-semibold text-slate-500">{label}</div>
                            {payload.map((p) => (
                              <div key={String(p.dataKey)} className="flex items-center gap-2">
                                <span className="h-0.5 w-3 rounded" style={{ background: COR[p.dataKey as LinhaOuOutra] }} />
                                <span className="font-bold text-slate-900">{fmtMedida(Number(p.value))}</span>
                                <span className="text-slate-500">{NOME[p.dataKey as LinhaOuOutra]}</span>
                              </div>
                            ))}
                          </div>
                        )
                      }}
                    />
                    <Bar dataKey="cadeiras" fill={COR.cadeiras} radius={[4, 4, 0, 0]} maxBarSize={28} />
                    <Bar dataKey="moveis" fill={COR.moveis} radius={[4, 4, 0, 0]} maxBarSize={28} />
                    {temOutros && <Bar dataKey="outros" fill={COR.outros} radius={[4, 4, 0, 0]} maxBarSize={28} />}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* Carteira — o que está na fábrica agora (não depende do período) */}
          <div className={card}>
            <h2 className="text-base font-bold text-[#0b1733]">Carteira em produção</h2>
            <p className="mb-4 text-xs text-slate-500">Ordens abertas hoje, valor dos pedidos</p>
            <div className="space-y-3">
              {carteira.porStatus.map((s) => {
                const max = Math.max(...carteira.porStatus.map((x) => x.valor), 1)
                return (
                  <div key={s.status}>
                    <div className="mb-1 flex items-baseline justify-between text-sm">
                      <span className="font-semibold text-slate-700">{NOME_STATUS[s.status]}</span>
                      <span className="text-slate-500">
                        <span className="font-bold text-slate-900">{brl(s.valor)}</span> · {s.ordens} OPs
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-100">
                      <div className="h-2 rounded-full bg-[#1b4fd6]" style={{ width: `${(s.valor / max) * 100}%` }} />
                    </div>
                  </div>
                )
              })}
            </div>
            <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-100 pt-4">
              {(['cadeiras', 'moveis'] as const).map((l) => (
                <div key={l}>
                  <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                    <span className="h-2 w-2 rounded-sm" style={{ background: COR[l] }} />{NOME[l]}
                  </p>
                  <p className="mt-1 text-lg font-black text-[#0b1733]">{brl(carteira.porLinha[l].valor)}</p>
                  <p className="text-xs text-slate-500">{carteira.porLinha[l].ordens} OPs · {qtd(carteira.porLinha[l].quantidade)} un.</p>
                </div>
              ))}
            </div>
            {carteira.atrasadas.ordens > 0 && (
              <div className="mt-4 rounded-xl bg-orange-50 px-3 py-2 text-xs text-orange-800">
                ⚠ <span className="font-bold">{carteira.atrasadas.ordens} atrasadas</span> · {brl(carteira.atrasadas.valor)} com prazo vencido
              </div>
            )}
          </div>
        </div>

        {/* Mais produzidos + concluídas no período */}
        <div className="grid gap-5 xl:grid-cols-2">
          <div className={card}>
            <h2 className="text-base font-bold text-[#0b1733]">Mais produzidos no período</h2>
            <p className="mb-4 text-xs text-slate-500">Top 8 por {medida === 'valor' ? 'valor' : 'unidades'}</p>
            {producao.topProdutos.length === 0 ? (
              <p className="text-sm text-slate-400">Nada concluído no período.</p>
            ) : (
              <div className="space-y-2.5">
                {producao.topProdutos.map((p) => {
                  const v = medida === 'valor' ? p.valor : p.quantidade
                  const max = medida === 'valor' ? producao.topProdutos[0].valor : producao.topProdutos[0].quantidade
                  return (
                    <div key={`${p.linha}|${p.produto}`} title={`${NOME[p.linha]} · ${qtd(p.quantidade)} un. · ${brl(p.valor)}`}>
                      <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
                        <span className="truncate text-slate-700">{p.produto}</span>
                        <span className="shrink-0 font-bold text-slate-900">{fmtMedida(v)}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-100">
                        <div className="h-1.5 rounded-full" style={{ width: `${max > 0 ? (v / max) * 100 : 0}%`, background: COR[p.linha] }} />
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          <div className={card}>
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-[#0b1733]">Concluídas no período</h2>
                <p className="text-xs text-slate-500">{producao.concluidas.length} ordens</p>
              </div>
              <Link href="/producao/ordens/cadeiras" className="text-sm font-semibold text-[#1b4fd6] hover:underline">Ver ordens →</Link>
            </div>
            <div className="max-h-80 overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-white text-left text-xs text-slate-500">
                  <tr><th className="py-1.5">OP</th><th>Cliente</th><th>Linha</th><th>Conclusão</th><th className="text-right">Valor</th></tr>
                </thead>
                <tbody>
                  {producao.concluidas.slice(0, 50).map((o) => {
                    const linhas = [...new Set(partesDaOrdem(o).map((x) => x.linha))]
                    return (
                      <tr key={o.id} className="border-t border-slate-100 hover:bg-slate-50">
                        <td className="py-1.5">
                          <Link href={`/producao/ordens/${o.id}`} className="font-semibold text-[#0b1733] hover:text-[#1b4fd6]">{o.numero}</Link>
                        </td>
                        <td className="max-w-[160px] truncate text-slate-600">{o.pedidos?.cliente_nome || '-'}</td>
                        <td>
                          <div className="flex gap-1">
                            {linhas.map((l) => (
                              <span key={l} className="flex items-center gap-1 text-xs text-slate-600">
                                <span className="h-2 w-2 rounded-sm" style={{ background: COR[l] }} />{NOME[l]}
                              </span>
                            ))}
                          </div>
                        </td>
                        <td className="text-slate-600">{dataBR(diaDeConclusao(o))}</td>
                        <td className="text-right font-semibold">{brl(valorDaOrdem(o))}</td>
                      </tr>
                    )
                  })}
                  {producao.concluidas.length === 0 && (
                    <tr><td colSpan={5} className="py-4 text-center text-slate-400">Nenhuma ordem concluída no período.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {!loading && alertas.length > 0 && (
          <div className="rounded-2xl border border-orange-200 bg-orange-50 p-5 shadow-sm">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-bold text-orange-800">⚠ Insumos com estoque baixo</h2>
              <Link href="/producao/estoque" className="text-sm font-semibold text-[#1b4fd6] hover:underline">Ir para Estoque →</Link>
            </div>
            <div className="space-y-1.5">
              {alertas.map((a) => (
                <div key={a.insumo_id} className="flex items-center justify-between rounded-xl bg-white/70 px-4 py-2 text-sm">
                  <span className="font-semibold text-slate-700">{a.producao_insumos?.nome || `Insumo #${a.insumo_id}`}</span>
                  <span className="text-slate-600">
                    atual: <span className="font-bold text-red-600">{Number(a.quantidade_atual).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} {a.producao_insumos?.unidade || ''}</span>
                    <span className="mx-2 text-slate-300">·</span>
                    mín: {Number(a.ponto_reposicao).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} {a.producao_insumos?.unidade || ''}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
