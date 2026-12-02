// Motor do sync de produtos com o Tiny.
//
// O limite do token é ~60 requisições/minuto — medido: a 3,3 req/s sustentadas,
// 38% das chamadas voltam "API Bloqueada", e o bloqueio derruba também as
// sincronizações do Financeiro, que usam o mesmo token. Por isso tudo aqui é
// sequencial com pausa de PAUSA_MS entre chamadas.
//
// Duas fases, retomáveis (o estado mora em producao_sync_tiny):
//   lista — varre produtos.pesquisa (100 por página) e atualiza o que já existe.
//           A listagem já traz nome, SKU, unidade, preço, preço promocional,
//           preço de custo e situação, sem custo extra.
//   novos — para cada ID novo, chama produto.obter (1 por produto) e insere só
//           se a categoria casar com a árvore de producao_categorias.
//
// O que o sync NUNCA toca: estoque, categoria de quem já existe, e o campo
// `ativo` (são controlados aqui dentro, não no Tiny).

import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizarCaminho } from '@/lib/tiny/categorias-produto'

const TINY_BASE = 'https://api.tiny.com.br/api2'
const PAUSA_MS = 1100 // ~55 req/min, com folga para o limite de 60 (a listagem traz 100 por página)

// Produto do Tiny sem categoria é descartado — e, como nunca entra no banco,
// voltaria a parecer "novo" em toda varredura. Guardamos quem já foi verificado
// e só perguntamos de novo depois desta janela, caso tenham categorizado lá.
const REVERIFICAR_SEM_CATEGORIA_DIAS = 30

// A fila de pendentes chega a milhares de IDs; gravar o estado a cada produto
// reescreveria esse JSON milhares de vezes. Grava de tantos em tantos.
const GRAVAR_A_CADA = 25

export type ResultadoSync = {
  fase: 'ocioso' | 'lista' | 'novos'
  paginasVarridas: number
  totalPaginas: number | null
  atualizados: number
  novos: number
  ignorados: number
  pendentes: number
  concluido: boolean
  segundos: number
  mensagem: string
}

type LinhaEstado = {
  fase: 'ocioso' | 'lista' | 'novos'
  ultima_pagina: number
  total_paginas: number | null
  novos_pendentes: string[]
  atualizados: number
  novos: number
  ignorados: number
  semCategoria: Set<string>
  semCategoriaEm: string | null
}

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms))

function texto(v: unknown): string | null {
  if (v === null || v === undefined) return null
  const s = String(v).trim()
  return s === '' ? null : s
}

function numero(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return isFinite(n) ? n : null
}

// A planilha grava "Ativo"/"Inativo" e a API devolve "A"/"I". Mantemos o
// vocabulário da planilha para a coluna não ficar com dois formatos.
function situacaoPorExtenso(v: unknown): string | null {
  const s = String(v ?? '').trim().toUpperCase()
  if (s === 'A') return 'Ativo'
  if (s === 'I') return 'Inativo'
  if (s === 'E') return 'Excluído'
  return null
}

async function chamarTiny(
  token: string,
  endpoint: string,
  params: Record<string, string> = {}
): Promise<Record<string, unknown>> {
  const body = new URLSearchParams({ token, formato: 'json', ...params })
  const res = await fetch(`${TINY_BASE}/${endpoint}.php`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    cache: 'no-store',
  })
  if (!res.ok) throw new Error(`Tiny HTTP ${res.status} em ${endpoint}`)

  const json = await res.json().catch(() => {
    throw new Error(`Resposta inválida da API Tiny em ${endpoint}`)
  })
  const retorno = json?.retorno
  if (!retorno) throw new Error(`Sem retorno da API Tiny em ${endpoint}`)

  if (Number(retorno.status_processamento) !== 3) {
    const erros = retorno.erros
    const msg = (Array.isArray(erros) ? erros[0]?.erro : erros?.erro) || `Erro na API Tiny em ${endpoint}`
    throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg))
  }
  return retorno as Record<string, unknown>
}

// Campos que a LISTAGEM já entrega. Só entram no update os que vieram
// preenchidos — nunca apagamos um dado bom com vazio.
function camposDaListagem(p: Record<string, unknown>) {
  const campos: Record<string, unknown> = { updated_at: new Date().toISOString() }
  const nome = texto(p.nome)
  if (nome) campos.nome = nome
  const sku = texto(p.codigo)
  if (sku) campos.sku = sku
  const unidade = texto(p.unidade)
  if (unidade) campos.unidade = unidade
  const situacao = situacaoPorExtenso(p.situacao)
  if (situacao) campos.situacao = situacao
  const preco = numero(p.preco)
  if (preco !== null) campos.preco = preco
  const promo = numero(p.preco_promocional)
  if (promo !== null) campos.preco_promocional = promo
  const custo = numero(p.preco_custo)
  if (custo !== null) campos.preco_custo = custo
  return campos
}

// Campos do DETALHE (produto.obter), usados só para inserir produto novo.
function camposDoDetalhe(d: Record<string, unknown>, categoriaId: number) {
  const agora = new Date().toISOString()
  return {
    tiny_id: String(d.id),
    nome: texto(d.nome) || '(sem descrição)',
    sku: texto(d.codigo),
    descricao_complementar: texto(d.descricao_complementar),
    observacoes: texto(d.obs),
    unidade: texto(d.unidade),
    ncm: texto(d.ncm),
    origem: texto(d.origem),
    cest: texto(d.cest),
    gtin: texto(d.gtin),
    preco: numero(d.preco),
    preco_custo: numero(d.preco_custo),
    preco_promocional: numero(d.preco_promocional),
    situacao: situacaoPorExtenso(d.situacao),
    estoque: 0, // estoque é controlado aqui, não vem do Tiny
    estoque_min: numero(d.estoque_minimo),
    estoque_max: numero(d.estoque_maximo),
    fornecedor: texto(d.nome_fornecedor),
    cod_fornecedor: texto(d.codigo_fornecedor),
    localizacao: texto(d.localizacao),
    marca: texto(d.marca),
    peso_liquido: numero(d.peso_liquido),
    peso_bruto: numero(d.peso_bruto),
    formato_embalagem: texto(d.tipoEmbalagem),
    largura_emb: numero(d.larguraEmbalagem),
    altura_emb: numero(d.alturaEmbalagem),
    comprimento_emb: numero(d.comprimentoEmbalagem),
    diametro_emb: numero(d.diametroEmbalagem),
    unidade_por_caixa: numero(d.unidade_por_caixa),
    tipo_tiny: texto(d.tipo),
    codigo_pai: texto(d.idProdutoPai) === '0' ? null : texto(d.idProdutoPai),
    categoria: texto(d.categoria),
    categoria_id: categoriaId,
    sob_encomenda: texto(d.sob_encomenda),
    dias_preparacao: texto(d.dias_preparacao),
    ativo: true,
    raw: d,
    updated_at: agora,
  }
}

export async function sincronizarProdutos(
  admin: SupabaseClient,
  token: string,
  orcamentoMs: number
): Promise<ResultadoSync> {
  const inicio = Date.now()
  const restaTempo = () => Date.now() - inicio < orcamentoMs - PAUSA_MS

  const { data: estadoBruto, error: erroEstado } = await admin
    .from('producao_sync_tiny')
    .select('*')
    .eq('id', 1)
    .maybeSingle()

  if (erroEstado) {
    const semTabela = erroEstado.code === 'PGRST205' || erroEstado.message?.includes('schema cache')
    throw new Error(
      semTabela
        ? 'A tabela producao_sync_tiny ainda não existe. Rode a migration 20240012_producao_sync_tiny.sql no SQL Editor do Supabase.'
        : erroEstado.message
    )
  }

  // O cache de "sem categoria" expira junto: passados os 30 dias, esvaziamos e
  // todos voltam a ser perguntados uma vez.
  const marcadoEm = estadoBruto?.sem_categoria_em ? new Date(estadoBruto.sem_categoria_em) : null
  const expirou = marcadoEm
    ? Date.now() - marcadoEm.getTime() > REVERIFICAR_SEM_CATEGORIA_DIAS * 24 * 3600 * 1000
    : false

  const estado: LinhaEstado = {
    fase: estadoBruto?.fase ?? 'ocioso',
    ultima_pagina: estadoBruto?.ultima_pagina ?? 0,
    total_paginas: estadoBruto?.total_paginas ?? null,
    novos_pendentes: Array.isArray(estadoBruto?.novos_pendentes) ? estadoBruto.novos_pendentes : [],
    atualizados: estadoBruto?.atualizados ?? 0,
    novos: estadoBruto?.novos ?? 0,
    ignorados: estadoBruto?.ignorados ?? 0,
    semCategoria: new Set<string>(
      expirou || !Array.isArray(estadoBruto?.sem_categoria) ? [] : estadoBruto.sem_categoria
    ),
    semCategoriaEm: expirou ? null : (estadoBruto?.sem_categoria_em ?? null),
  }

  // Ciclo novo: 'ocioso' significa que o anterior terminou — recomeça do zero.
  // O cache de sem-categoria NÃO é zerado aqui: ele é o que mantém o ciclo barato.
  if (estado.fase === 'ocioso') {
    estado.fase = 'lista'
    estado.ultima_pagina = 0
    estado.total_paginas = null
    estado.novos_pendentes = []
    estado.atualizados = 0
    estado.novos = 0
    estado.ignorados = 0
    const { error: erroReset } = await admin.from('producao_sync_tiny').update({
      fase: 'lista', ultima_pagina: 0, total_paginas: null, novos_pendentes: [],
      atualizados: 0, novos: 0, ignorados: 0,
      sem_categoria: [...estado.semCategoria],
      sem_categoria_em: estado.semCategoriaEm,
      iniciado_em: new Date().toISOString(), terminado_em: null,
      status: 'parcial', mensagem: 'Varrendo o catálogo…',
    }).eq('id', 1)

    // Coluna sem_categoria só existe depois da 20240013.
    if (erroReset) {
      const semColuna = erroReset.code === 'PGRST204' || /sem_categoria/.test(erroReset.message || '')
      throw new Error(
        semColuna
          ? 'Falta a migration 20240013_sync_tiny_sem_categoria.sql. Rode-a no SQL Editor do Supabase — sem ela o sync reconsultaria ~4.000 produtos sem categoria toda noite.'
          : erroReset.message
      )
    }
  }

  // de-para das categorias, para a fase 'novos'
  const { data: cats } = await admin.from('producao_categorias').select('id, caminho_norm')
  const mapaCategoria = new Map<string, number>()
  for (const c of cats || []) {
    const r = c as { id: number; caminho_norm: string }
    mapaCategoria.set(r.caminho_norm, r.id)
  }

  let paginasVarridas = 0
  let processados = 0

  // ─── FASE 1 · LISTA ───────────────────────────────────────────────────────
  while (estado.fase === 'lista' && restaTempo()) {
    const pagina = estado.ultima_pagina + 1
    const retorno = await chamarTiny(token, 'produtos.pesquisa', { pagina: String(pagina) })
    await dormir(PAUSA_MS)

    estado.total_paginas = Number(retorno.numero_paginas ?? 1)
    const itens = Array.isArray(retorno.produtos) ? (retorno.produtos as Record<string, unknown>[]) : []
    const produtos = itens
      .map((i) => (i.produto ?? i) as Record<string, unknown>)
      .filter((p) => p?.id)

    if (produtos.length > 0) {
      const ids = produtos.map((p) => String(p.id))
      const { data: existentes } = await admin
        .from('producao_produtos')
        .select('id, tiny_id')
        .in('tiny_id', ids)

      const mapa = new Map<string, number>()
      for (const e of existentes || []) {
        const r = e as { id: number; tiny_id: string }
        mapa.set(r.tiny_id, r.id)
      }

      for (const p of produtos) {
        const tinyId = String(p.id)
        const linhaId = mapa.get(tinyId)
        if (linhaId) {
          const { error } = await admin
            .from('producao_produtos')
            .update(camposDaListagem(p))
            .eq('id', linhaId)
          if (!error) estado.atualizados++
        } else if (!estado.semCategoria.has(tinyId) && !estado.novos_pendentes.includes(tinyId)) {
          // Desconhecido e ainda não descartado por falta de categoria: vai para
          // a fila do detalhe. Quem está no cache é pulado sem gastar chamada.
          estado.novos_pendentes.push(tinyId)
        }
      }
    }

    estado.ultima_pagina = pagina
    paginasVarridas++

    const acabou = produtos.length === 0 || pagina >= (estado.total_paginas ?? 1)
    if (acabou) estado.fase = 'novos'

    await admin.from('producao_sync_tiny').update({
      fase: estado.fase,
      ultima_pagina: estado.ultima_pagina,
      total_paginas: estado.total_paginas,
      novos_pendentes: estado.novos_pendentes,
      atualizados: estado.atualizados,
      ultima_execucao: new Date().toISOString(),
      status: 'parcial',
      mensagem: acabou
        ? `Catálogo varrido (${estado.total_paginas} páginas). ${estado.novos_pendentes.length} produtos novos para detalhar.`
        : `Varrendo o catálogo… página ${pagina} de ${estado.total_paginas}`,
    }).eq('id', 1)
  }

  // ─── FASE 2 · NOVOS ───────────────────────────────────────────────────────
  while (estado.fase === 'novos' && estado.novos_pendentes.length > 0 && restaTempo()) {
    const tinyId = estado.novos_pendentes[0]
    try {
      const retorno = await chamarTiny(token, 'produto.obter', { id: tinyId })
      await dormir(PAUSA_MS)
      const detalhe = retorno.produto as Record<string, unknown> | undefined

      const caminho = normalizarCaminho(String(detalhe?.categoria ?? ''))
      const categoriaId = caminho ? mapaCategoria.get(caminho) : undefined

      if (detalhe && categoriaId) {
        const { error } = await admin
          .from('producao_produtos')
          .upsert(camposDoDetalhe(detalhe, categoriaId), { onConflict: 'tiny_id' })
        if (error) throw new Error(error.message)
        estado.novos++
      } else {
        // Sem categoria na árvore → fica de fora da Produção, como combinado,
        // e entra no cache para não ser reconsultado em todo ciclo.
        estado.semCategoria.add(tinyId)
        estado.ignorados++
      }
    } catch (e) {
      // Um produto problemático não pode travar o ciclo inteiro: conta como
      // ignorado e segue. Ele reaparece na varredura do dia seguinte (não vai
      // para o cache: a falha pode ter sido momentânea).
      console.error(`sync produto ${tinyId}:`, e)
      estado.ignorados++
    }

    estado.novos_pendentes.shift()
    processados++

    if (processados % GRAVAR_A_CADA === 0) {
      await admin.from('producao_sync_tiny').update({
        novos_pendentes: estado.novos_pendentes,
        novos: estado.novos,
        ignorados: estado.ignorados,
        sem_categoria: [...estado.semCategoria],
        sem_categoria_em: estado.semCategoriaEm ?? new Date().toISOString(),
        ultima_execucao: new Date().toISOString(),
        mensagem: `Detalhando produtos novos… faltam ${estado.novos_pendentes.length}`,
      }).eq('id', 1)
    }
  }

  // ─── Fechamento ───────────────────────────────────────────────────────────
  const concluido = estado.fase === 'novos' && estado.novos_pendentes.length === 0
  const segundos = Math.round((Date.now() - inicio) / 1000)
  const mensagem = concluido
    ? `Sincronizado: ${estado.atualizados} atualizados, ${estado.novos} novos, ${estado.ignorados} ignorados por não ter categoria (${estado.semCategoria.size} no cache, não serão reconsultados por 30 dias).`
    : estado.fase === 'lista'
      ? `Parcial: varridas ${estado.ultima_pagina} de ${estado.total_paginas ?? '?'} páginas.`
      : `Parcial: faltam ${estado.novos_pendentes.length} produtos novos para detalhar.`

  // Grava sempre no fim: a fase 2 só persiste de 25 em 25, então o que sobrou
  // do último bloco precisa ser salvo aqui para a próxima execução continuar.
  await admin.from('producao_sync_tiny').update({
    fase: concluido ? 'ocioso' : estado.fase,
    novos_pendentes: estado.novos_pendentes,
    novos: estado.novos,
    ignorados: estado.ignorados,
    sem_categoria: [...estado.semCategoria],
    sem_categoria_em: estado.semCategoriaEm ?? new Date().toISOString(),
    terminado_em: concluido ? new Date().toISOString() : null,
    ultima_execucao: new Date().toISOString(),
    status: concluido ? 'ok' : 'parcial',
    mensagem,
  }).eq('id', 1)

  return {
    fase: concluido ? 'ocioso' : estado.fase,
    paginasVarridas,
    totalPaginas: estado.total_paginas,
    atualizados: estado.atualizados,
    novos: estado.novos,
    ignorados: estado.ignorados,
    pendentes: estado.novos_pendentes.length,
    concluido,
    segundos,
    mensagem,
  }
}
