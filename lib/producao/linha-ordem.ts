// Linha de produção de uma OP: cadeiras (estofaria) ou móveis.
//
// A fonte é a categoria do Tiny de cada produto da OP — a raiz da árvore diz
// a linha. Estofados e Sofás e Poltronas passam pela estofaria e por isso
// contam como Cadeiras (decisão do usuário em 03/12/2026).
//
// Uma OP pode ter as duas linhas (pedido com cadeira e mesa): ela aparece nas
// duas abas, porque os dois setores têm o que fabricar nela.
//
// Sem categoria nos itens, cai no tipo de produto da OP e, por último, no
// texto do produto. Se nada disso decide, a OP fica sem linha e aparece nas
// duas abas marcada — nunca some da tela.

import { normalizarCaminho } from '@/lib/tiny/categorias-produto'

export type Linha = 'cadeiras' | 'moveis'

// Raízes da árvore do Tiny, já normalizadas (ver normalizarCaminho)
const RAIZ_LINHA: Record<string, Linha> = {
  cadeiras: 'cadeiras',
  estofados: 'cadeiras',
  'sofás e poltronas': 'cadeiras',
  'sofas e poltronas': 'cadeiras',
  moveis: 'moveis',
  'moveis fabricados': 'moveis',
  'moveis de aço': 'moveis',
  'moveis de aco': 'moveis',
}

const PALAVRAS_CADEIRAS = ['cadeira', 'poltrona', 'sofá', 'sofa', 'banqueta', 'longarina', 'estofad', 'puff', 'mocho']
const PALAVRAS_MOVEIS = [
  'mesa', 'armário', 'armario', 'estante', 'gaveteiro', 'balcão', 'balcao', 'roupeiro',
  'guarda', 'painel', 'móvel', 'movel', 'marcenaria', 'arquivo', 'prateleira', 'rack', 'aparador',
]

export function linhaDaCategoria(caminho: string | null | undefined): Linha | null {
  if (!caminho) return null
  const raiz = normalizarCaminho(caminho).split(' > ')[0]
  return RAIZ_LINHA[raiz] ?? null
}

function linhasDoTexto(texto: string | null | undefined): Set<Linha> {
  const achadas = new Set<Linha>()
  if (!texto) return achadas
  const t = texto.toLowerCase()
  if (PALAVRAS_CADEIRAS.some((p) => t.includes(p))) achadas.add('cadeiras')
  if (PALAVRAS_MOVEIS.some((p) => t.includes(p))) achadas.add('moveis')
  return achadas
}

// Linha de UM item: categoria do produto, depois o texto da descrição.
// Usado pelo dashboard para dividir o que foi produzido num pedido misto.
export function linhaDoItem(item: ItemParaLinha): Linha | null {
  const p = item.producao_produtos
  const pelaCategoria = linhaDaCategoria(p?.producao_categorias?.caminho) ?? linhaDaCategoria(p?.categoria)
  if (pelaCategoria) return pelaCategoria
  const pelaDescricao = linhasDoTexto(item.descricao)
  return pelaDescricao.size === 1 ? [...pelaDescricao][0] : null
}

export type ItemParaLinha = {
  descricao: string | null
  producao_produtos: {
    categoria: string | null
    producao_categorias: { caminho: string } | null
  } | null
}

// Escolha manual guardada em producao_ordens.linha (NULL = automático)
export type LinhaManual = Linha | 'ambas' | null

export function linhasDaEscolha(escolha: LinhaManual | undefined): Set<Linha> | null {
  if (escolha === 'cadeiras' || escolha === 'moveis') return new Set([escolha])
  if (escolha === 'ambas') return new Set<Linha>(['cadeiras', 'moveis'])
  return null
}

export function linhasDaOrdem(ordem: {
  produto: string | null
  linha?: LinhaManual
  producao_tipos_produto: { nome: string } | null
  producao_ordem_itens: ItemParaLinha[] | null
}): Set<Linha> {
  // 0. Transferência manual vence o cálculo
  const manual = linhasDaEscolha(ordem.linha)
  if (manual) return manual

  return linhasAutomaticas(ordem)
}

export function linhasAutomaticas(ordem: {
  produto: string | null
  producao_tipos_produto: { nome: string } | null
  producao_ordem_itens: ItemParaLinha[] | null
}): Set<Linha> {
  // 1. Categoria do Tiny de cada item
  const pelaCategoria = new Set<Linha>()
  for (const item of ordem.producao_ordem_itens || []) {
    const p = item.producao_produtos
    const linha = linhaDaCategoria(p?.producao_categorias?.caminho) ?? linhaDaCategoria(p?.categoria)
    if (linha) pelaCategoria.add(linha)
  }
  if (pelaCategoria.size > 0) return pelaCategoria

  // 2. Tipo de produto da OP ("Cadeira / Poltrona", "Móvel / Marcenaria"…)
  const peloTipo = linhasDoTexto(ordem.producao_tipos_produto?.nome)
  if (peloTipo.size > 0) return peloTipo

  // 3. Texto: descrição dos itens e o produto da OP
  const pelosTextos = new Set<Linha>()
  for (const item of ordem.producao_ordem_itens || []) {
    linhasDoTexto(item.descricao).forEach((l) => pelosTextos.add(l))
  }
  linhasDoTexto(ordem.produto).forEach((l) => pelosTextos.add(l))
  return pelosTextos
}
