-- ============================================================================
-- Ergotex CRM · Produção — Linha da OP escolhida à mão (Cadeiras × Móveis)
--
-- A aba de cada OP (OP Cadeiras / OP Móveis) é calculada pela categoria do
-- Tiny dos produtos — ver lib/producao/linha-ordem.ts. Quando o cálculo erra,
-- ou o produto não tem categoria, o usuário transfere a OP para a outra aba.
--
--   linha = NULL       → automático (pela categoria dos produtos)
--   linha = 'cadeiras' → só na aba OP Cadeiras
--   linha = 'moveis'   → só na aba OP Móveis
--   linha = 'ambas'    → nas duas abas
--
-- O sync do Tiny não escreve nesta coluna: escolha manual nunca é desfeita.
--
-- Aditivo e idempotente. Rodar depois de 20240016. Executar no SQL Editor.
-- ============================================================================

ALTER TABLE producao_ordens
  ADD COLUMN IF NOT EXISTS linha TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'producao_ordens_linha_check'
  ) THEN
    ALTER TABLE producao_ordens
      ADD CONSTRAINT producao_ordens_linha_check
      CHECK (linha IS NULL OR linha IN ('cadeiras', 'moveis', 'ambas'));
  END IF;
END $$;

COMMENT ON COLUMN producao_ordens.linha IS
  'Linha escolhida à mão: cadeiras | moveis | ambas. NULL = automático pela categoria do Tiny dos produtos.';
