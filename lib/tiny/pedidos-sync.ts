// Motor do sync de PEDIDOS do Tiny → pedidos, pedido_itens e Ordem de Produção.
//
// A API do Tiny não expõe ordem de produção para leitura (só "gerar ordem de
// produção do pedido", que é escrita). O que ela entrega é o pedido completo
// com itens, então a OP nasce deste lado.
//
// Mesmo ritmo do sync de produtos: sequencial, ~55 req/min, retomável — o
// token é compartilhado com o Financeiro e bloqueia se for forçado.
//
// Duas fases (estado em producao_sync_pedidos):
//   lista   — pedidos.pesquisa na janela de dias, 100 por página. Enfileira os ids.
//   detalhe — pedido.obter de cada id: grava o pedido, os itens e cria a OP.

import type { SupabaseClient } from '@supabase/supabase-js'
import { criarOrdemDoPedido } from '@/lib/producao/criar-ordem-pedido'

const TINY_BASE = 'https://api.tiny.com.br/api2'
const PAUSA_MS = 1100
const GRAVAR_A_CADA = 10

// Janela padrão. O Tiny filtra pedido por data com dataInicial/dataFinal.
export const JANELA_DIAS_PADRAO = 90

export type ResultadoSyncPedidos = {
  fase: 'ocioso' | 'lista' | 'detalhe'
  paginasVarridas: number
  totalPaginas: number | null
  pedidosNovos: number
  pedidosAtualizados: number
  ordensCriadas: number
  ordensAtualizadas: number
  erros: number
  pendentes: number
  concluido: boolean
  segundos: number
  mensagem: string
}

const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms))

function texto(v: unknown): string | null {
  if (v === null || v === undefined) return null
  const s = String(v).trim()
  return s === '' ? null : s
}

function num(v: unknown): number {
  const n = Number(v)
  return isFinite(n) ? n : 0
}

function dataBrParaISO(v: unknown): string | null {
  const s = String(v ?? '').trim()
  if (!s || s === '0000-00-00') return null
  const p = s.split(' ')[0].split('/')
  if (p.length !== 3) return null
  return `${p[2]}-${p[1].padStart(2, '0')}-${p[0].padStart(2, '0')}`
}

function dataParaTiny(d: Date): string {
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}

// Situação do Tiny (texto) → status_global do pedido aqui.
// Vistas na conta da Ergotex: Entregue, Cancelado, Preparando envio, Em aberto,
// Enviado, Faturado, Pronto para envio, Aprovado.
function statusGlobal(situacao: string | null): string {
  const s = (situacao || '').toLowerCase()
  if (s.includes('cancelad')) return 'CANCELADO'
  if (s.includes('entregue')) return 'ENTREGUE'
  if (s.includes('enviado')) return 'EM_ENTREGA'
  if (s.includes('pronto')) return 'PRONTO'
  if (s.includes('preparando')) return 'EM_PRODUCAO'
  return 'VENDIDO'
}

// Situação do pedido no Tiny → status da ORDEM DE PRODUÇÃO.
// Venda entregue, enviada ou pronta para envio significa produção terminada;
// sem isso a fila nasceria com centenas de ordens de coisa já entregue.
// Status válidos da OP: AGUARDANDO, EM_ANDAMENTO, QUALIDADE, CONCLUIDO, CANCELADO.
export function statusDaOrdem(situacao: string | null): string {
  const s = (situacao || '').toLowerCase()
  if (s.includes('entregue') || s.includes('enviado') || s.includes('pronto')) return 'CONCLUIDO'
  if (s.includes('preparando') || s.includes('faturado')) return 'EM_ANDAMENTO'
  return 'AGUARDANDO'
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

// Grava o pedido e seus itens. Devolve o id local e se foi criado agora.
async function gravarPedido(
  admin: SupabaseClient,
  ped: Record<string, unknown>
): Promise<{
  id: number
  novo: boolean
  descricao: string | null
  prazo: string | null
  gerarOp: boolean
  statusOrdem: string
  dataConclusao: string | null
} | null> {
  const tinyId = String(ped.id ?? '')
  if (!tinyId) return null

  const cliente = (ped.cliente ?? {}) as Record<string, unknown>
  const entrega = (ped.endereco_entrega ?? {}) as Record<string, unknown>
  const situacao = texto(ped.situacao)
  const prazo = dataBrParaISO(ped.data_prevista)

  const registro = {
    tiny_id: tinyId,
    tiny_numero: texto(ped.numero),
    numero: `TINY-${texto(ped.numero) ?? tinyId}`,
    origem: 'tiny',
    situacao_tiny: situacao,
    status_global: statusGlobal(situacao),
    cliente_nome: texto(cliente.nome) ?? texto(ped.nome),
    vendedor: texto(ped.nome_vendedor),
    uf: texto(entrega.uf) ?? texto(cliente.uf),
    cidade: texto(entrega.cidade) ?? texto(cliente.cidade),
    data_pedido: dataBrParaISO(ped.data_pedido),
    data_entrega: dataBrParaISO(ped.data_entrega),
    data_envio: dataBrParaISO(ped.data_envio),
    data_faturamento: dataBrParaISO(ped.data_faturamento),
    prazo_entrega: prazo,
    valor_produtos: num(ped.total_produtos),
    valor_frete: num(ped.valor_frete),
    valor_desconto: num(ped.valor_desconto),
    valor_total: num(ped.total_pedido),
    observacoes: texto(ped.obs),
    updated_at: new Date().toISOString(),
  }

  // gerar_op=false significa que alguém apagou a OP de propósito; não reabrimos.
  const { data: jaExiste } = await admin
    .from('pedidos')
    .select('id, gerar_op')
    .eq('tiny_id', tinyId)
    .maybeSingle()

  const gerarOp = jaExiste ? (jaExiste as { gerar_op: boolean | null }).gerar_op !== false : true

  let pedidoId: number
  if (jaExiste) {
    pedidoId = (jaExiste as { id: number }).id
    const { error } = await admin.from('pedidos').update(registro).eq('id', pedidoId)
    if (error) throw new Error(`pedido ${tinyId}: ${error.message}`)
  } else {
    const { data, error } = await admin.from('pedidos').insert(registro).select('id').single()
    if (error || !data) throw new Error(`pedido ${tinyId}: ${error?.message}`)
    pedidoId = (data as { id: number }).id
  }

  // Itens: o Tiny é a fonte, então regravamos a lista inteira a cada sync.
  const itensTiny = Array.isArray(ped.itens) ? (ped.itens as Record<string, unknown>[]) : []
  const itens = itensTiny.map((i) => (i.item ?? i) as Record<string, unknown>)

  let descricaoPrincipal: string | null = null
  if (itens.length > 0) {
    const idsTiny = itens.map((i) => String(i.id_produto ?? '')).filter(Boolean)
    const { data: produtos } = idsTiny.length
      ? await admin.from('producao_produtos').select('id, tiny_id').in('tiny_id', idsTiny)
      : { data: [] }
    const porTiny = new Map(
      (produtos || []).map((p) => [(p as { tiny_id: string }).tiny_id, (p as { id: number }).id])
    )

    await admin.from('pedido_itens').delete().eq('pedido_id', pedidoId)
    await admin.from('pedido_itens').insert(
      itens.map((i) => {
        const qtd = num(i.quantidade) || 1
        const unit = num(i.valor_unitario)
        return {
          pedido_id: pedidoId,
          produto_id: porTiny.get(String(i.id_produto ?? '')) ?? null,
          tiny_id_produto: texto(i.id_produto),
          codigo: texto(i.codigo),
          unidade: texto(i.unidade),
          descricao: texto(i.descricao),
          quantidade: qtd,
          valor_tabela: unit,
          valor_unitario: unit,
          subtotal: unit * qtd,
        }
      })
    )
    descricaoPrincipal = texto(itens[0].descricao)
  }

  // Ordem concluída fecha com a data real do Tiny, na ordem em que a produção
  // de fato terminou: entrega, senão envio, senão faturamento.
  const dataConclusao =
    dataBrParaISO(ped.data_entrega) ?? dataBrParaISO(ped.data_envio) ?? dataBrParaISO(ped.data_faturamento)

  return {
    id: pedidoId,
    novo: !jaExiste,
    descricao: descricaoPrincipal,
    prazo,
    gerarOp,
    statusOrdem: statusDaOrdem(situacao),
    dataConclusao,
  }
}

export async function sincronizarPedidos(
  admin: SupabaseClient,
  token: string,
  orcamentoMs: number,
  janelaDias = JANELA_DIAS_PADRAO
): Promise<ResultadoSyncPedidos> {
  const inicio = Date.now()
  const restaTempo = () => Date.now() - inicio < orcamentoMs - PAUSA_MS

  const { data: bruto, error: erroEstado } = await admin
    .from('producao_sync_pedidos')
    .select('*')
    .eq('id', 1)
    .maybeSingle()

  if (erroEstado) {
    const semTabela = erroEstado.code === 'PGRST205' || erroEstado.message?.includes('schema cache')
    throw new Error(
      semTabela
        ? 'A tabela producao_sync_pedidos ainda não existe. Rode a migration 20240014_pedidos_tiny.sql no SQL Editor do Supabase.'
        : erroEstado.message
    )
  }

  const estado = {
    fase: (bruto?.fase ?? 'ocioso') as 'ocioso' | 'lista' | 'detalhe',
    ultima_pagina: bruto?.ultima_pagina ?? 0,
    total_paginas: (bruto?.total_paginas ?? null) as number | null,
    fila: (Array.isArray(bruto?.fila) ? bruto.fila : []) as string[],
    pedidos_novos: bruto?.pedidos_novos ?? 0,
    pedidos_atualizados: bruto?.pedidos_atualizados ?? 0,
    ordens_criadas: bruto?.ordens_criadas ?? 0,
    ordens_atualizadas: bruto?.ordens_atualizadas ?? 0,
    erros: bruto?.erros ?? 0,
  }

  if (estado.fase === 'ocioso') {
    estado.fase = 'lista'
    estado.ultima_pagina = 0
    estado.total_paginas = null
    estado.fila = []
    estado.pedidos_novos = 0
    estado.pedidos_atualizados = 0
    estado.ordens_criadas = 0
    estado.ordens_atualizadas = 0
    estado.erros = 0
    await admin.from('producao_sync_pedidos').update({
      fase: 'lista', ultima_pagina: 0, total_paginas: null, fila: [],
      pedidos_novos: 0, pedidos_atualizados: 0, ordens_criadas: 0, ordens_atualizadas: 0, erros: 0,
      iniciado_em: new Date().toISOString(), terminado_em: null,
      status: 'parcial', mensagem: 'Buscando pedidos no Tiny…',
    }).eq('id', 1)
  }

  const hoje = new Date()
  const desde = new Date(hoje.getTime() - janelaDias * 24 * 3600 * 1000)
  let paginasVarridas = 0
  let processados = 0

  // ─── FASE 1 · LISTA ───────────────────────────────────────────────────────
  while (estado.fase === 'lista' && restaTempo()) {
    const pagina = estado.ultima_pagina + 1
    const retorno = await chamarTiny(token, 'pedidos.pesquisa', {
      pagina: String(pagina),
      dataInicial: dataParaTiny(desde),
      dataFinal: dataParaTiny(hoje),
    })
    await dormir(PAUSA_MS)

    estado.total_paginas = Number(retorno.numero_paginas ?? 1)
    const lista = Array.isArray(retorno.pedidos) ? (retorno.pedidos as Record<string, unknown>[]) : []
    for (const linha of lista) {
      const p = (linha.pedido ?? linha) as Record<string, unknown>
      const id = String(p.id ?? '')
      if (id && !estado.fila.includes(id)) estado.fila.push(id)
    }

    estado.ultima_pagina = pagina
    paginasVarridas++
    const acabou = lista.length === 0 || pagina >= (estado.total_paginas ?? 1)
    if (acabou) estado.fase = 'detalhe'

    await admin.from('producao_sync_pedidos').update({
      fase: estado.fase,
      ultima_pagina: estado.ultima_pagina,
      total_paginas: estado.total_paginas,
      fila: estado.fila,
      ultima_execucao: new Date().toISOString(),
      status: 'parcial',
      mensagem: acabou
        ? `${estado.fila.length} pedidos na janela de ${janelaDias} dias.`
        : `Buscando pedidos… página ${pagina} de ${estado.total_paginas}`,
    }).eq('id', 1)
  }

  // ─── FASE 2 · DETALHE + OP ────────────────────────────────────────────────
  while (estado.fase === 'detalhe' && estado.fila.length > 0 && restaTempo()) {
    const tinyId = estado.fila[0]
    try {
      const retorno = await chamarTiny(token, 'pedido.obter', { id: tinyId })
      await dormir(PAUSA_MS)
      const ped = retorno.pedido as Record<string, unknown> | undefined
      if (!ped) throw new Error('pedido sem corpo no retorno')

      const salvo = await gravarPedido(admin, ped)
      if (salvo) {
        if (salvo.novo) estado.pedidos_novos++
        else estado.pedidos_atualizados++

        // Todo pedido vira OP (decisão do usuário), menos os cancelados —
        // não faz sentido abrir ordem para venda cancelada.
        const cancelado = statusGlobal(texto(ped.situacao)) === 'CANCELADO'
        if (!cancelado && salvo.gerarOp) {
          // try/catch próprio: falhar a ordem não pode apagar o fato de que o
          // pedido foi gravado, mas também não pode passar em silêncio.
          try {
            const antes = await admin
              .from('producao_ordens')
              .select('id, status, status_sync, data_conclusao')
              .eq('pedido_id', salvo.id)
              .limit(1)
              .maybeSingle()

            if (!antes.data) {
              await criarOrdemDoPedido(
                admin, salvo.id, salvo.descricao, salvo.prazo, salvo.statusOrdem, salvo.dataConclusao
              )
              estado.ordens_criadas++
            } else {
              // A ordem acompanha o pedido no Tiny — mas só enquanto ninguém
              // mexeu nela aqui. status <> status_sync significa alteração
              // manual, e manual sempre vence.
              const o = antes.data as {
                id: number; status: string; status_sync: string | null; data_conclusao: string | null
              }
              const intocada = o.status_sync !== null && o.status === o.status_sync
              if (intocada && o.status !== salvo.statusOrdem) {
                await admin.from('producao_ordens').update({
                  status: salvo.statusOrdem,
                  status_sync: salvo.statusOrdem,
                  data_conclusao:
                    salvo.statusOrdem === 'CONCLUIDO' ? (o.data_conclusao ?? salvo.dataConclusao) : null,
                  updated_at: new Date().toISOString(),
                }).eq('id', o.id)
                // Entrou em andamento pelo Tiny: marca o início, se ainda não tem
                if (salvo.statusOrdem === 'EM_ANDAMENTO') {
                  await admin.from('producao_ordens')
                    .update({ iniciada_em: new Date().toISOString() })
                    .eq('id', o.id)
                    .is('iniciada_em', null)
                }
                estado.ordens_atualizadas++
              } else if (intocada && o.status === 'CONCLUIDO' && !o.data_conclusao && salvo.dataConclusao) {
                // Fecha a data das ordens que o backfill da migration concluiu
                // sem saber a data de entrega.
                await admin.from('producao_ordens')
                  .update({ data_conclusao: salvo.dataConclusao, updated_at: new Date().toISOString() })
                  .eq('id', o.id)
                estado.ordens_atualizadas++
              }
            }
          } catch (e) {
            console.error(`OP do pedido ${tinyId}:`, e)
            estado.erros++
          }
        }
      }
    } catch (e) {
      console.error(`sync pedido ${tinyId}:`, e)
      estado.erros++
    }

    estado.fila.shift()
    processados++

    if (processados % GRAVAR_A_CADA === 0) {
      await admin.from('producao_sync_pedidos').update({
        fila: estado.fila,
        pedidos_novos: estado.pedidos_novos,
        pedidos_atualizados: estado.pedidos_atualizados,
        ordens_criadas: estado.ordens_criadas,
        ordens_atualizadas: estado.ordens_atualizadas,
        erros: estado.erros,
        ultima_execucao: new Date().toISOString(),
        mensagem: `Trazendo pedidos e gerando OPs… faltam ${estado.fila.length}`,
      }).eq('id', 1)
    }
  }

  // ─── FASE 3 · ORDENS ÓRFÃS ────────────────────────────────────────────────
  // Rede de segurança: pedido do Tiny que ficou sem OP (gravado numa execução
  // em que a criação falhou) é recuperado aqui, sem depender de novo ciclo.
  let orfaosRestantes = 0
  if (estado.fase === 'detalhe' && estado.fila.length === 0 && restaTempo()) {
    const { data: pedidosTiny } = await admin
      .from('pedidos')
      .select('id, status_global')
      .eq('origem', 'tiny')
      .neq('status_global', 'CANCELADO')
      .neq('gerar_op', false)

    const { data: comOrdem } = await admin
      .from('producao_ordens')
      .select('pedido_id')
      .not('pedido_id', 'is', null)

    const jaTem = new Set((comOrdem || []).map((o) => (o as { pedido_id: number }).pedido_id))
    const orfaos = (pedidosTiny || [])
      .map((p) => (p as { id: number }).id)
      .filter((id) => !jaTem.has(id))

    orfaosRestantes = orfaos.length
    for (const pedidoId of orfaos) {
      // Sem tempo: o que sobrou fica para a próxima execução, e o sync NÃO se
      // declara concluído — era assim que 85 pedidos ficavam sem ordem com a
      // tela dizendo "Sincronizado".
      if (!restaTempo()) break
      try {
        const { data: itens } = await admin
          .from('pedido_itens')
          .select('descricao')
          .eq('pedido_id', pedidoId)
          .limit(1)
        const { data: ped } = await admin
          .from('pedidos')
          .select('prazo_entrega, situacao_tiny, data_entrega, data_envio, data_faturamento')
          .eq('id', pedidoId)
          .maybeSingle()

        const p = ped as {
          prazo_entrega: string | null
          situacao_tiny: string | null
          data_entrega: string | null
          data_envio: string | null
          data_faturamento: string | null
        } | null

        await criarOrdemDoPedido(
          admin,
          pedidoId,
          (itens?.[0] as { descricao: string | null } | undefined)?.descricao ?? null,
          p?.prazo_entrega ?? null,
          statusDaOrdem(p?.situacao_tiny ?? null),
          p?.data_entrega ?? p?.data_envio ?? p?.data_faturamento ?? null
        )
        estado.ordens_criadas++
        orfaosRestantes--
      } catch (e) {
        console.error(`OP órfã do pedido ${pedidoId}:`, e)
        estado.erros++
        orfaosRestantes--
      }
    }
  }

  const concluido = estado.fase === 'detalhe' && estado.fila.length === 0 && orfaosRestantes <= 0
  const segundos = Math.round((Date.now() - inicio) / 1000)
  const mensagem = concluido
    ? `Sincronizado: ${estado.pedidos_novos} pedidos novos, ${estado.pedidos_atualizados} atualizados, ${estado.ordens_criadas} ordens criadas, ${estado.ordens_atualizadas} ordens atualizadas${estado.erros ? `, ${estado.erros} com erro` : ''}.`
    : estado.fase === 'lista'
      ? `Parcial: ${estado.ultima_pagina} de ${estado.total_paginas ?? '?'} páginas de pedidos.`
      : estado.fila.length > 0
        ? `Parcial: faltam ${estado.fila.length} pedidos para detalhar.`
        : `Parcial: faltam ${orfaosRestantes} pedidos sem ordem de produção.`

  await admin.from('producao_sync_pedidos').update({
    fase: concluido ? 'ocioso' : estado.fase,
    fila: estado.fila,
    pedidos_novos: estado.pedidos_novos,
    pedidos_atualizados: estado.pedidos_atualizados,
    ordens_criadas: estado.ordens_criadas,
    ordens_atualizadas: estado.ordens_atualizadas,
    erros: estado.erros,
    terminado_em: concluido ? new Date().toISOString() : null,
    ultima_execucao: new Date().toISOString(),
    status: concluido ? 'ok' : 'parcial',
    mensagem,
  }).eq('id', 1)

  return {
    fase: concluido ? 'ocioso' : estado.fase,
    paginasVarridas,
    totalPaginas: estado.total_paginas,
    pedidosNovos: estado.pedidos_novos,
    pedidosAtualizados: estado.pedidos_atualizados,
    ordensCriadas: estado.ordens_criadas,
    ordensAtualizadas: estado.ordens_atualizadas,
    erros: estado.erros,
    pendentes: estado.fila.length,
    concluido,
    segundos,
    mensagem,
  }
}
