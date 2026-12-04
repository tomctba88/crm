-- ============================================================================
-- Ergotex CRM · Produção — Apagar de vez as OPs abertas pelo CRM
--
-- Decisão do usuário (03/12/2026): a Produção usa só as OPs do Tiny, e as que
-- o CRM abriu ao fechar lead são apagadas definitivamente.
--
-- OP do CRM = origem diferente de 'tiny'. Inclui origem NULL: as OPs que o
-- CRM abriu depois da migration 20240014 nasceram sem origem preenchida.
--
-- Mesmas regras do botão "Excluir" da tela (api/producao/ordens/excluir):
--   apagadas junto (cascata) → etapas, itens, peças e chapas consumidas
--   ficam sem ordem (NULL)  → apontamentos e perdas (histórico de mão de obra)
--   NÃO apaga               → OP com movimentação de estoque: baixa de estoque
--                             é histórico. Elas aparecem na 2ª consulta abaixo.
--
-- O pós-venda e o lead NÃO são tocados. Não tem volta: rodar uma vez.
-- ============================================================================

-- 1) Apaga e lista o que foi apagado
DELETE FROM producao_ordens o
 WHERE o.origem IS DISTINCT FROM 'tiny'
   AND NOT EXISTS (SELECT 1 FROM producao_movimentos_estoque m WHERE m.ordem_id = o.id)
   AND NOT EXISTS (SELECT 1 FROM producao_movimentos_produto m WHERE m.ordem_id = o.id)
RETURNING o.id, o.numero, o.produto, o.status;

-- 2) OPs do CRM que ficaram por ter movimentação de estoque (deve vir vazio)
SELECT o.id, o.numero, o.produto, o.status
  FROM producao_ordens o
 WHERE o.origem IS DISTINCT FROM 'tiny';
