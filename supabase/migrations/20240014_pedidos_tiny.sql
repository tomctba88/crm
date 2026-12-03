-- ============================================================================
-- Ergotex CRM · Pedidos do Tiny → Ordens de Produção
--
-- POR QUE ASSIM: a API do Tiny não expõe ordem de produção para leitura. Os
-- únicos recursos de produção, em v2 e v3, são "gerar ordem de produção do
-- pedido" — escrita. Não existe pesquisar/obter OP. O que a API entrega é o
-- PEDIDO completo, com itens (id_produto, código, descrição, qtd, valor).
-- Então o pedido vem do Tiny e a OP nasce aqui, pela espinha que já existe.
-- Este sistema passa a ser a fonte da verdade da produção.
--
-- Decisões do usuário (02/12/2026): todo pedido vira OP, janela de 90 dias.
--
-- Aditivo e idempotente. Rodar depois de 20240013. Executar no SQL Editor.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Origem Tiny no pedido
--    cliente_nome existe porque o cliente do Tiny pode não ter cadastro em
--    `clientes`; guardamos o nome para não perder a informação.
-- ---------------------------------------------------------------------------
ALTER TABLE pedidos
  ADD COLUMN IF NOT EXISTS tiny_id       TEXT,
  ADD COLUMN IF NOT EXISTS tiny_numero   TEXT,
  ADD COLUMN IF NOT EXISTS origem        TEXT,   -- 'crm' (padrão histórico) | 'tiny'
  ADD COLUMN IF NOT EXISTS situacao_tiny TEXT,   -- texto cru: Entregue, Preparando envio…
  ADD COLUMN IF NOT EXISTS data_pedido   DATE,
  ADD COLUMN IF NOT EXISTS cliente_nome  TEXT;

-- chave do upsert: reimportar o mesmo pedido atualiza, não duplica
CREATE UNIQUE INDEX IF NOT EXISTS uq_pedidos_tiny
  ON pedidos(tiny_id) WHERE tiny_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_pedidos_origem ON pedidos(origem);

-- o que já existia veio do CRM
UPDATE pedidos SET origem = 'crm' WHERE origem IS NULL;

-- ---------------------------------------------------------------------------
-- 2. Rastro do item do Tiny
--    tiny_id_produto é o id do produto no Tiny; serve para ligar o item a
--    producao_produtos mesmo quando o SKU muda.
-- ---------------------------------------------------------------------------
ALTER TABLE pedido_itens
  ADD COLUMN IF NOT EXISTS tiny_id_produto TEXT,
  ADD COLUMN IF NOT EXISTS codigo          TEXT,
  ADD COLUMN IF NOT EXISTS unidade         TEXT;

CREATE INDEX IF NOT EXISTS idx_pedido_itens_tiny ON pedido_itens(tiny_id_produto);

-- ---------------------------------------------------------------------------
-- 3. OP sem pós-venda
--    Até aqui toda OP vinha do CRM e pos_venda_id era NOT NULL. Pedido do Tiny
--    não tem pós-venda. Afrouxar a coluna é aditivo: as 31 OPs existentes
--    continuam com o seu pos_venda_id intacto.
-- ---------------------------------------------------------------------------
ALTER TABLE producao_ordens ALTER COLUMN pos_venda_id DROP NOT NULL;

ALTER TABLE producao_ordens
  ADD COLUMN IF NOT EXISTS origem TEXT;   -- 'crm' | 'tiny'

UPDATE producao_ordens SET origem = 'crm' WHERE origem IS NULL;

CREATE INDEX IF NOT EXISTS idx_producao_ordens_origem ON producao_ordens(origem);

-- ---------------------------------------------------------------------------
-- 4. Estado do sync de pedidos (mesma ideia do sync de produtos: retomável,
--    porque são ~300 pedidos na janela e cada um custa uma chamada de detalhe
--    a ~1/s)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS producao_sync_pedidos (
  id              INTEGER PRIMARY KEY DEFAULT 1,
  fase            TEXT NOT NULL DEFAULT 'ocioso',  -- 'ocioso' | 'lista' | 'detalhe'
  ultima_pagina   INTEGER NOT NULL DEFAULT 0,
  total_paginas   INTEGER,
  fila            JSONB NOT NULL DEFAULT '[]'::jsonb,  -- tiny_ids de pedido à espera do detalhe

  pedidos_novos      INTEGER NOT NULL DEFAULT 0,
  pedidos_atualizados INTEGER NOT NULL DEFAULT 0,
  ordens_criadas     INTEGER NOT NULL DEFAULT 0,
  erros              INTEGER NOT NULL DEFAULT 0,

  iniciado_em     TIMESTAMPTZ,
  terminado_em    TIMESTAMPTZ,
  ultima_execucao TIMESTAMPTZ,
  status          TEXT,
  mensagem        TEXT,

  CONSTRAINT producao_sync_pedidos_linha_unica CHECK (id = 1)
);

INSERT INTO producao_sync_pedidos (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 5. RLS
-- ---------------------------------------------------------------------------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['producao_sync_pedidos'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_autenticados', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO authenticated USING (true) WITH CHECK (true)',
      t || '_autenticados', t
    );
  END LOOP;
END $$;

-- ============================================================================
-- Pronto. O sync traz os pedidos dos últimos 90 dias e gera uma OP para cada
-- um, com os itens do pedido, do mesmo jeito que a OP do CRM nasce.
-- ============================================================================
