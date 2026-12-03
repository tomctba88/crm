import { NextResponse } from 'next/server'
import { createClient as createAdminClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server-client'
import { getTinyToken } from '@/lib/tiny/client'
import { sincronizarPedidos, JANELA_DIAS_PADRAO } from '@/lib/tiny/pedidos-sync'

export const maxDuration = 300

const ORCAMENTO_MANUAL_MS = 45_000
const ORCAMENTO_CRON_MS = 280_000

function admin() {
  return createAdminClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!
  )
}

// POST — botão "Sincronizar pedidos (Tiny)". Avança um pedaço e devolve o
// progresso; a tela chama de novo até concluir.
export async function POST(req: Request) {
  try {
    const supabase = await createClient()
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Não autenticado.' }, { status: 401 })

    const body = await req.json().catch(() => ({}))
    const orcamento = Number(body?.orcamento_ms) > 0
      ? Math.min(Number(body.orcamento_ms), ORCAMENTO_CRON_MS)
      : ORCAMENTO_MANUAL_MS
    const janela = Number(body?.janela_dias) > 0 ? Number(body.janela_dias) : JANELA_DIAS_PADRAO

    const token = await getTinyToken(supabase)
    const resultado = await sincronizarPedidos(admin(), token, orcamento, janela)
    return NextResponse.json(resultado)
  } catch (e) {
    console.error('ERRO sync pedidos Tiny (manual):', e)
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Erro interno.' },
      { status: 500 }
    )
  }
}

// GET — Vercel Cron, sem sessão. Mesmo esquema do sync de produtos.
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
    const resultado = await sincronizarPedidos(cliente, token, ORCAMENTO_CRON_MS)
    return NextResponse.json(resultado)
  } catch (e) {
    console.error('ERRO sync pedidos Tiny (cron):', e)
    const msg = e instanceof Error ? e.message : 'Erro interno.'
    await admin()
      .from('producao_sync_pedidos')
      .update({ status: 'erro', mensagem: msg, ultima_execucao: new Date().toISOString() })
      .eq('id', 1)
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
