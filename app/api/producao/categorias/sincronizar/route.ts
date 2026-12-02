import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server-client'
import { getTinyToken } from '@/lib/tiny/client'
import { buscarArvoreCategorias } from '@/lib/tiny/categorias-produto'

export const maxDuration = 60

// A tabela só existe depois da migration 20240011 rodar no Supabase. Sem isso o
// PostgREST devolve "Could not find the table ... in the schema cache", que não
// diz o que fazer — então traduzimos.
function mensagemErro(erro: { code?: string; message: string }): string {
  if (erro.code === 'PGRST205' || erro.message.includes('schema cache')) {
    return 'A tabela producao_categorias ainda não existe. Rode a migration 20240011_producao_categorias.sql no SQL Editor do Supabase e tente de novo.'
  }
  return erro.message
}

// POST /api/producao/categorias/sincronizar
// Puxa a árvore de categorias de produto do Tiny e espelha em producao_categorias.
// É UMA chamada só na API do Tiny (produtos.categorias.arvore), então roda em
// segundos e não encosta no limite de 60 req/min do token.
export async function POST() {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 })

    const token = await getTinyToken(supabase)
    const categorias = await buscarArvoreCategorias(token)

    if (categorias.length === 0) {
      return NextResponse.json({ error: 'O Tiny não devolveu nenhuma categoria.' }, { status: 400 })
    }

    const admin = createAdminClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!
    )

    const agora = new Date().toISOString()
    const { data: antes, error: erroLeitura } = await admin.from('producao_categorias').select('tiny_id')
    if (erroLeitura) return NextResponse.json({ error: mensagemErro(erroLeitura) }, { status: 400 })

    const existentes = new Set((antes || []).map((c) => (c as { tiny_id: string }).tiny_id))

    const { error } = await admin
      .from('producao_categorias')
      .upsert(
        categorias.map((c) => ({ ...c, ativo: true, updated_at: agora })),
        { onConflict: 'tiny_id' }
      )
    if (error) return NextResponse.json({ error: mensagemErro(error) }, { status: 400 })

    // Categoria apagada no Tiny vira inativa aqui — nunca é removida, porque
    // pode ter produto apontando para ela.
    const vivos = categorias.map((c) => c.tiny_id)
    const sumidos = [...existentes].filter((id) => !vivos.includes(id))
    if (sumidos.length > 0) {
      await admin
        .from('producao_categorias')
        .update({ ativo: false, updated_at: agora })
        .in('tiny_id', sumidos)
    }

    const novas = categorias.filter((c) => !existentes.has(c.tiny_id)).length

    return NextResponse.json({
      total: categorias.length,
      novas,
      atualizadas: categorias.length - novas,
      inativadas: sumidos.length,
      raizes: categorias.filter((c) => c.nivel === 1).length,
    })
  } catch (e) {
    console.error('ERRO sync categorias Tiny:', e)
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Erro interno.' },
      { status: 500 }
    )
  }
}
