// De onde vêm as Ordens de Produção que o sistema usa.
//
// Desde 03/12/2026, por decisão do usuário, a Produção trabalha só com as OPs
// que vêm do Tiny (pedidos-sync). As OPs que o CRM abria ao fechar um lead
// (criarOrdemProducao, ancorada no pós-venda) deixam de nascer e as que já
// existem somem das telas da Produção — mas NÃO são apagadas: é temporário.
//
// Para voltar a usar as OPs do CRM, basta trocar para false. Nada mais muda.
export const SO_ORDENS_DO_TINY = true

// Aplica o filtro de origem numa consulta de producao_ordens.
// Uso: apenasOrdensDoTiny(supabase.from('producao_ordens').select(...))
// (Q solto de propósito: amarrar ao tipo do builder do Supabase estoura a
// inferência do TypeScript — "Type instantiation is excessively deep".)
export function apenasOrdensDoTiny<Q>(consulta: Q): Q {
  if (!SO_ORDENS_DO_TINY) return consulta
  return (consulta as unknown as { eq: (coluna: string, valor: string) => Q }).eq('origem', 'tiny')
}
