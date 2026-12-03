'use client'

// Em qual aba a OP aparece (OP Cadeiras / OP Móveis) e a transferência à mão.
// A escolha manual fica em producao_ordens.linha; "Automático" limpa a escolha
// e a OP volta a seguir a categoria do Tiny dos produtos.

import { useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/browser-client'
import {
  linhasAutomaticas,
  linhasDaEscolha,
  type ItemParaLinha,
  type Linha,
  type LinhaManual,
} from '@/lib/producao/linha-ordem'

type Dados = {
  produto: string | null
  linha: LinhaManual
  producao_tipos_produto: { nome: string } | null
  producao_ordem_itens: ItemParaLinha[] | null
}

const OPCOES: { valor: LinhaManual; label: string }[] = [
  { valor: 'cadeiras', label: 'Cadeiras' },
  { valor: 'moveis', label: 'Móveis' },
  { valor: 'ambas', label: 'As duas' },
  { valor: null, label: 'Automático' },
]

export function descreverLinhas(linhas: Set<Linha>): string {
  if (linhas.size === 2) return 'OP Cadeiras e OP Móveis'
  if (linhas.has('cadeiras')) return 'OP Cadeiras'
  if (linhas.has('moveis')) return 'OP Móveis'
  return 'as duas abas (linha não identificada)'
}

export default function OrdemLinha({
  ordemId,
  onMudar,
}: {
  ordemId: number
  // avisa a tela da ordem, para o "← Ordens" voltar para a aba certa
  onMudar?: (linhas: Set<Linha>) => void
}) {
  const supabase = useMemo(() => createClient(), [])
  const [dados, setDados] = useState<Dados | null>(null)
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState('')

  async function carregar() {
    const { data, error } = await supabase
      .from('producao_ordens')
      .select('produto,linha,producao_tipos_produto(nome),producao_ordem_itens(descricao,producao_produtos(categoria,producao_categorias(caminho)))')
      .eq('id', ordemId)
      .single()
    if (error) {
      setErro(
        /linha/.test(error.message)
          ? 'Transferência indisponível: rode a migration 20240017_linha_op.sql no Supabase.'
          : `Erro ao carregar a linha: ${error.message}`
      )
      return
    }
    setErro('')
    const d = data as unknown as Dados
    setDados(d)
    onMudar?.(linhasDaEscolha(d.linha) ?? linhasAutomaticas(d))
  }

  useEffect(() => {
    carregar()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ordemId])

  async function escolher(valor: LinhaManual) {
    setSalvando(true)
    const { error } = await supabase
      .from('producao_ordens')
      .update({ linha: valor, updated_at: new Date().toISOString() })
      .eq('id', ordemId)
    if (error) setErro(`Erro ao transferir: ${error.message}`)
    else await carregar()
    setSalvando(false)
  }

  const card = 'bg-white border border-slate-200 rounded-2xl p-5 shadow-sm'

  if (erro && !dados) {
    return (
      <div className={card}>
        <h2 className="mb-2 text-base font-bold text-[#0b1733]">Aba da ordem</h2>
        <p className="text-sm text-amber-700">{erro}</p>
      </div>
    )
  }
  if (!dados) return null

  const automaticas = linhasAutomaticas(dados)
  const atuais = linhasDaEscolha(dados.linha) ?? automaticas

  return (
    <div className={card}>
      <h2 className="mb-1 text-base font-bold text-[#0b1733]">Aba da ordem</h2>
      <p className="mb-3 text-sm text-slate-500">
        Aparece em <span className="font-semibold text-slate-700">{descreverLinhas(atuais)}</span>
        {dados.linha ? ' · escolhida à mão' : ' · automático, pela categoria dos produtos'}
      </p>
      <div className="flex flex-wrap gap-2">
        {OPCOES.map((o) => {
          const ativa = dados.linha === o.valor
          return (
            <button
              key={o.label}
              onClick={() => escolher(o.valor)}
              disabled={salvando || ativa}
              title={o.valor === null ? `Volta a seguir a categoria: ${descreverLinhas(automaticas)}` : undefined}
              className={`rounded-xl px-3 py-1.5 text-sm font-semibold transition-colors disabled:opacity-60 ${
                ativa ? 'bg-[#0b1733] text-white' : 'border border-slate-300 text-slate-600 hover:bg-slate-50'
              }`}
            >
              {o.label}
            </button>
          )
        })}
      </div>
      {erro && <p className="mt-2 text-sm text-red-600">{erro}</p>}
    </div>
  )
}
