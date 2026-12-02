-- ============================================================================
-- Ergotex CRM · Produção — Estado do sync automático de produtos com o Tiny
--
-- Por que guardar estado: o token do Tiny sustenta ~60 requisições/minuto, então
-- varrer as 169 páginas do catálogo leva ~3 minutos — mais do que o tempo máximo
-- de uma função serverless em alguns planos. O sync é retomável: cada execução
-- avança o que consegue dentro do orçamento de tempo e grava onde parou; a
-- próxima continua dali.
--
-- Duas fases:
--   'lista'  — varre produtos.pesquisa e atualiza preço, custo, situação, nome,
--              SKU e unidade de quem já existe. NÃO mexe em estoque, categoria
--              nem no campo ativo (controlados aqui dentro).
--   'novos'  — para cada ID que apareceu no Tiny e não existe aqui, chama
--              produto.obter (1 por produto) e insere SÓ se tiver categoria.
--
-- Aditivo e idempotente. Rodar depois de 20240011. Executar no SQL Editor.
-- ============================================================================

CREATE TABLE IF NOT EXISTS producao_sync_tiny (
  id               INTEGER PRIMARY KEY DEFAULT 1,
  fase             TEXT NOT NULL DEFAULT 'ocioso',  -- 'ocioso' | 'lista' | 'novos'
  ultima_pagina    INTEGER NOT NULL DEFAULT 0,      -- última página já varrida
  total_paginas    INTEGER,
  novos_pendentes  JSONB NOT NULL DEFAULT '[]'::jsonb,  -- tiny_ids à espera do detalhe

  -- contadores da passada corrente (zerados quando um ciclo novo começa)
  atualizados      INTEGER NOT NULL DEFAULT 0,
  novos            INTEGER NOT NULL DEFAULT 0,
  ignorados        INTEGER NOT NULL DEFAULT 0,      -- novos sem categoria na árvore

  iniciado_em      TIMESTAMPTZ,
  terminado_em     TIMESTAMPTZ,
  ultima_execucao  TIMESTAMPTZ,
  status           TEXT,                            -- 'ok' | 'parcial' | 'erro'
  mensagem         TEXT,

  CONSTRAINT producao_sync_tiny_linha_unica CHECK (id = 1)
);

-- a linha única de estado
INSERT INTO producao_sync_tiny (id) VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- RLS — leitura/escrita para autenticados, como nas demais tabelas de produção.
-- O cron não passa por aqui: usa a service role key, que ignora RLS.
-- ---------------------------------------------------------------------------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['producao_sync_tiny'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_autenticados', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO authenticated USING (true) WITH CHECK (true)',
      t || '_autenticados', t
    );
  END LOOP;
END $$;

-- ============================================================================
-- Pronto. O cron diário bate em /api/producao/produtos/sincronizar (GET, com
-- CRON_SECRET) e o botão "Sincronizar produtos (Tiny)" na tela de Produtos
-- chama o mesmo motor em POST, em lotes, até terminar.
-- ============================================================================
