-- ============================================================================
-- Ergotex CRM · Produção — Excluir ordem de produção
--
-- O sync abre uma OP por pedido do Tiny, e a janela de 90 dias trouxe muita
-- venda já entregue. Quem apaga essas OPs precisa que elas NÃO voltem na
-- próxima sincronização — por isso o pedido ganha gerar_op.
--
-- gerar_op = false significa "este pedido não deve abrir ordem". O sync
-- respeita essa marca tanto ao detalhar o pedido quanto na recuperação de
-- ordens órfãs.
--
-- Aditivo e idempotente. Rodar depois de 20240014. Executar no SQL Editor.
-- ============================================================================

ALTER TABLE pedidos
  ADD COLUMN IF NOT EXISTS gerar_op BOOLEAN NOT NULL DEFAULT TRUE;

COMMENT ON COLUMN pedidos.gerar_op IS
  'false = o sync não abre (nem reabre) ordem de produção para este pedido. Marcado automaticamente quando a OP é excluída à mão.';

CREATE INDEX IF NOT EXISTS idx_pedidos_gerar_op ON pedidos(gerar_op) WHERE gerar_op = FALSE;

-- ============================================================================
-- Nota sobre o que acontece ao excluir uma OP:
--   cascata automática  → producao_etapas, producao_ordem_itens,
--                         producao_pecas, producao_chapas_consumidas
--   ficam soltos (NULL) → apontamentos e perdas
--   BLOQUEIAM a exclusão → producao_movimentos_estoque e
--                          producao_movimentos_produto (sem ON DELETE)
-- A API recusa a exclusão quando há movimentação de estoque, em vez de
-- deixar o banco devolver erro de chave estrangeira: baixa de estoque é
-- histórico financeiro, não se apaga junto com a ordem.
-- ============================================================================
