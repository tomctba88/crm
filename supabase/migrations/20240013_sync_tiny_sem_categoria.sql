-- ============================================================================
-- Ergotex CRM · Produção — Cache de produtos do Tiny sem categoria
--
-- O problema que isto resolve: hoje há 4.314 produtos no Tiny que não existem
-- em producao_produtos, e 93% deles não têm categoria — ou seja, são
-- descartados pelo sync. Como nunca entram no banco, voltam a ser
-- "desconhecidos" na varredura seguinte, e o cron gastaria ~73 minutos TODA
-- noite consultando os mesmos ~4.000 produtos para descartá-los de novo.
--
-- Guardamos quem já foi verificado e não tinha categoria. A fila de detalhe
-- pula esses IDs até a verificação expirar (30 dias), para o caso de alguém
-- categorizar o produto no Tiny depois.
--
-- Aditivo e idempotente. Rodar depois de 20240012. Executar no SQL Editor.
-- ============================================================================

ALTER TABLE producao_sync_tiny
  ADD COLUMN IF NOT EXISTS sem_categoria    JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS sem_categoria_em TIMESTAMPTZ;

COMMENT ON COLUMN producao_sync_tiny.sem_categoria IS
  'tiny_ids já consultados que não têm categoria na árvore. Pulados na fila de detalhe até sem_categoria_em completar 30 dias.';

-- ============================================================================
-- Pronto. A primeira passada ainda precisa perguntar ao Tiny sobre cada um dos
-- desconhecidos uma vez (~80 min); a partir daí as noites ficam baratas.
-- ============================================================================
