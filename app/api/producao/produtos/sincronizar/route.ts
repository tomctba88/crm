import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server-client'
import { getTinyToken } from '@/lib/tiny/client'
import { sincronizarProdutos } from '@/lib/tiny/produtos-sync'

export const maxDuration = 300

// Orçamento de tempo de cada execução. O POST usa um pedaço curto para a tela
// mostrar progresso e o navegador repetir a chamada; o cron usa o máximo.
const ORCAMENTO_MANUAL_MS = 45_000
const ORCAMENTO_CRON_MS = 280_000

function admin() {
  return createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )
}

// POST — botão "Sincronizar produtos (Tiny)" na tela de Produtos.
// Avança um pedaço e devolve o progresso; a tela chama de novo até concluir.
export async function POST(req: Request) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 })

    const body = await req.json().catch(() => ({}))
    const orcamento = Number(body?.orcamento_ms) > 0
      ? Math.min(Number(body.orcamento_ms), ORCAMENTO_CRON_MS)
      : ORCAMENTO_MANUAL_MS

    const token = await getTinyToken(supabase)
    const resultado = await sincronizarProdutos(admin(), token, orcamento)
    return NextResponse.json(resultado)
  } catch (e) {
    console.error('ERRO sync produtos Tiny (manual):', e)
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Erro interno.' },
      { status: 500 }
    )
  }
}

// GET — chamado pelo Vercel Cron, sem sessão de usuário.
// O Vercel manda "Authorization: Bearer $CRON_SECRET" quando a variável existe.
// Sem CRON_SECRET configurado a rota recusa, para não ficar aberta na internet.
export async function GET(req: Request) {
  const segredo = process.env.CRON_SECRET
  if (!segredo) {
    return NextResponse.json(
      { error: 'CRON_SECRET não configurado no projeto do Vercel.' },
      { status: 503 }
    )
  }
  if (req.headers.get('authorization') !== `Bearer ${segredo}`) {
    return NextResponse.json({ error: 'Não autorizado.' }, { status: 401 })
  }

  try {
    const cliente = admin()
    const token = await getTinyToken(cliente)
    const resultado = await sincronizarProdutos(cliente, token, ORCAMENTO_CRON_MS)
    return NextResponse.json(resultado)
  } catch (e) {
    console.error('ERRO sync produtos Tiny (cron):', e)
    const msg = e instanceof Error ? e.message : 'Erro interno.'
    await admin()
      .from('producao_sync_tiny')
      .update({ status: 'erro', mensagem: msg, ultima_execucao: new Date().toISOString() })
      .eq('id', 1)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
