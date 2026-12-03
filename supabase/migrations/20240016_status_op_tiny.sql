-- ============================================================================
-- Ergotex CRM · Produção — Status da OP espelha a situação do pedido no Tiny
--
-- A janela de 90 dias trouxe ~220 vendas já entregues, e todas abriram OP em
-- AGUARDANDO. Em vez de apagar essas ordens (o que levaria junto o histórico
-- que alimenta volume, curva ABC, produtividade e tempo de fabricação), a OP
-- passa a nascer com o status que corresponde à situação do pedido.
--
-- De-para:
--   Entregue, Enviado, Pronto para envio  → CONCLUIDO
--   Preparando envio, Faturado            → EM_ANDAMENTO
--   Aprovado, Em aberto, demais           → AGUARDANDO
--   Cancelado                             → não abre OP (já era assim)
--
-- status_sync guarda o último status escrito pelo sync. Enquanto status ==
-- status_sync, o sync pode continuar atualizando; se alguém mexeu na mão, a
-- alteração manual vence e o sync não encosta mais naquela ordem.
--
-- Aditivo e idempotente. Rodar depois de 20240015. Executar no SQL Editor.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Datas reais do pedido (vêm do pedido.obter; o sync preenche na passada
--    seguinte). data_entrega é a que vira data_conclusao da OP.
-- ---------------------------------------------------------------------------
ALTER TABLE pedidos
  ADD COLUMN IF NOT EXISTS data_entrega     DATE,
  ADD COLUMN IF NOT EXISTS data_envio       DATE,
  ADD COLUMN IF NOT EXISTS data_faturamento DATE;

-- ---------------------------------------------------------------------------
-- 2. Memória do que o sync escreveu
-- ---------------------------------------------------------------------------
ALTER TABLE producao_ordens
  ADD COLUMN IF NOT EXISTS status_sync TEXT;

COMMENT ON COLUMN producao_ordens.status_sync IS
  'Último status gravado pelo sync do Tiny. Se status <> status_sync, alguém mudou à mão e o sync para de atualizar esta ordem.';

-- contador novo do painel de sincronização
ALTER TABLE producao_sync_pedidos
  ADD COLUMN IF NOT EXISTS ordens_atualizadas INTEGER NOT NULL DEFAULT 0;

-- ---------------------------------------------------------------------------
-- 3. Backfill das ordens que já vieram do Tiny
--    Só mexe nas que ainda estão em AGUARDANDO — ordem que alguém já moveu
--    fica como está.
-- ---------------------------------------------------------------------------
UPDATE producao_ordens o
   SET status = CASE
         WHEN p.situacao_tiny IN ('Entregue', 'Enviado', 'Pronto para envio') THEN 'CONCLUIDO'
         WHEN p.situacao_tiny IN ('Preparando envio', 'Faturado')             THEN 'EM_ANDAMENTO'
         ELSE 'AGUARDANDO'
       END,
       status_sync = CASE
         WHEN p.situacao_tiny IN ('Entregue', 'Enviado', 'Pronto para envio') THEN 'CONCLUIDO'
         WHEN p.situacao_tiny IN ('Preparando envio', 'Faturado')             THEN 'EM_ANDAMENTO'
         ELSE 'AGUARDANDO'
       END,
       updated_at = NOW()
  FROM pedidos p
 WHERE o.pedido_id = p.id
   AND o.origem = 'tiny'
   AND o.status = 'AGUARDANDO';

-- data_conclusao fica para o sync preencher com a data de entrega real do
-- Tiny, que ainda não está no banco. Sem chute aqui: tempo de fabricação é
-- indicador, não pode nascer com data inventada.

-- ============================================================================
-- Pronto. Depois desta migration, rode o sync uma vez: ele preenche as datas
-- de entrega/envio/faturamento e fecha a data_conclusao das ordens concluídas.
-- ============================================================================
