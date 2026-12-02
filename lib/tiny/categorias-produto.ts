// Árvore de categorias de PRODUTO do Tiny (produtos.categorias.arvore).
// Não confundir com lib/tiny/categorias.ts, que trata do plano de contas do
// Financeiro — são coisas diferentes com nome parecido.

export type NoArvoreTiny = {
  id: string
  descricao: string
  nodes?: NoArvoreTiny[]
}

export type CategoriaPlana = {
  tiny_id: string
  descricao: string
  pai_tiny_id: string | null
  caminho: string // "Moveis  Fabricados >> Soft 15mm >> Armários" (cru, como vem do Tiny)
  caminho_norm: string // "moveis fabricados > soft 15mm > armários"
  nivel: number
}

const SEPARADOR = ' >> '

// Deixa comparável o caminho que vem da API (" >> ") com o da planilha (" > "),
// que ainda trazem espaços duplos e sobras nas pontas.
// ATENÇÃO: a mesma regra está em producao_categoria_norm() na migration
// 20240011 — se mudar aqui, mude lá.
export function normalizarCaminho(caminho: string): string {
  return String(caminho || '')
    .replace(/>+/g, '>')
    .split('>')
    .map((parte) => parte.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' > ')
    .toLowerCase()
}

// Achata a árvore do Tiny em linhas prontas para producao_categorias.
export function achatarArvore(nodes: unknown): CategoriaPlana[] {
  const saida: CategoriaPlana[] = []

  function percorrer(lista: unknown, trilha: string[], nivel: number, pai: string | null) {
    if (!Array.isArray(lista)) return
    for (const bruto of lista) {
      const no = bruto as NoArvoreTiny
      if (!no?.id) continue
      const descricao = String(no.descricao ?? '').trim() || '(sem nome)'
      const trilhaAtual = [...trilha, descricao]
      const caminho = trilhaAtual.join(SEPARADOR)
      saida.push({
        tiny_id: String(no.id),
        descricao,
        pai_tiny_id: pai,
        caminho,
        caminho_norm: normalizarCaminho(caminho),
        nivel,
      })
      percorrer(no.nodes, trilhaAtual, nivel + 1, String(no.id))
    }
  }

  percorrer(nodes, [], 1, null)
  return saida
}

// produtos.categorias.arvore é o único endpoint do Tiny que devolve o array
// direto em `retorno`, sem status_processamento — por isso não usa tinyFetch().
export async function buscarArvoreCategorias(token: string): Promise<CategoriaPlana[]> {
  const body = new URLSearchParams({ token, formato: 'json' })
  const res = await fetch('https://api.tiny.com.br/api2/produtos.categorias.arvore.php', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    cache: 'no-store',
  })

  if (!res.ok) throw new Error(`Tiny HTTP ${res.status} ao buscar categorias`)

  const json = await res.json().catch(() => {
    throw new Error('Resposta inválida da API Tiny ao buscar categorias')
  })

  const retorno = json?.retorno
  if (!Array.isArray(retorno)) {
    const erros = retorno?.erros
    const msg = (Array.isArray(erros) ? erros[0]?.erro : erros?.erro) || 'Sem árvore de categorias no retorno do Tiny'
    throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg))
  }

  return achatarArvore(retorno)
}
