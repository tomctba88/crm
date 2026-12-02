-- ============================================================================
-- Ergotex CRM · Produção — Categorias de produto (espelho da árvore do Tiny)
--
-- Por que uma tabela e não só o texto que já existe em producao_produtos.categoria:
--   1. O Tiny guarda a categoria como ÁRVORE (3 níveis, 107 nós). O texto solto
--      "Moveis  Fabricados >> Soft 15mm >> Armários" não deixa filtrar por
--      "tudo que é Soft 15mm" nem montar seletor em árvore.
--   2. A planilha exporta o caminho com " > " e a API devolve " >> ", com
--      espaços duplos e acentuação inconsistentes. Guardamos o caminho cru e o
--      normalizado (caminho_norm) para o de-para funcionar nos dois sentidos.
--
-- A árvore é puxada da API do Tiny (produtos.categorias.arvore — 1 chamada só)
-- pelo botão "Sincronizar categorias" na aba Produção → Produtos.
--
-- Aditivo e idempotente. Rodar depois de 20240010. Executar no SQL Editor.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. A árvore de categorias
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS producao_categorias (
  id           SERIAL PRIMARY KEY,
  tiny_id      TEXT NOT NULL,              -- id do nó no Tiny
  descricao    TEXT NOT NULL,              -- nome só deste nível, ex: "Armários"
  pai_tiny_id  TEXT,                       -- NULL = categoria raiz
  caminho      TEXT NOT NULL,              -- "Moveis  Fabricados >> Soft 15mm >> Armários"
  caminho_norm TEXT NOT NULL,              -- "moveis fabricados > soft 15mm > armários"
  nivel        INTEGER NOT NULL DEFAULT 1, -- 1 = raiz
  ativo        BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- tiny_id é a chave do upsert do sincronizador
CREATE UNIQUE INDEX IF NOT EXISTS uq_producao_categorias_tiny
  ON producao_categorias(tiny_id);

-- caminho_norm é a chave do de-para planilha → categoria.
-- Verificado nos 107 nós da árvore da Ergotex: não há colisão.
CREATE UNIQUE INDEX IF NOT EXISTS uq_producao_categorias_norm
  ON producao_categorias(caminho_norm);

CREATE INDEX IF NOT EXISTS idx_producao_categorias_pai
  ON producao_categorias(pai_tiny_id);

-- ---------------------------------------------------------------------------
-- 2. Ligação produto → categoria (aditiva; producao_produtos.categoria TEXT
--    continua existindo e sendo preenchida como sempre)
-- ---------------------------------------------------------------------------
ALTER TABLE producao_produtos
  ADD COLUMN IF NOT EXISTS categoria_id INTEGER REFERENCES producao_categorias(id);

CREATE INDEX IF NOT EXISTS idx_producao_produtos_categoria
  ON producao_produtos(categoria_id);

-- ---------------------------------------------------------------------------
-- 3. Normalizador do caminho — a MESMA regra do normalizarCaminho() de
--    lib/tiny/categorias-produto.ts. Se mudar lá, mude aqui.
--    "Moveis  Fabricados >> Soft 15mm >> Armários " → "moveis fabricados > soft 15mm > armários"
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION producao_categoria_norm(txt TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT btrim(lower(
    regexp_replace(                        -- 3) espaçamento do separador
      regexp_replace(                      -- 2) espaços em branco repetidos
        regexp_replace(txt, '>+', '>', 'g'),  -- 1) ">>" e ">>>" viram ">"
      '\s+', ' ', 'g'),
    '\s*>\s*', ' > ', 'g')
  ));
$$;

-- ---------------------------------------------------------------------------
-- 4. Backfill — liga o que já foi importado antes desta migration
--    (produtos cujo texto de categoria casa com um nó da árvore)
-- ---------------------------------------------------------------------------
UPDATE producao_produtos p
   SET categoria_id = c.id
  FROM producao_categorias c
 WHERE p.categoria_id IS NULL
   AND p.categoria IS NOT NULL
   AND producao_categoria_norm(p.categoria) = c.caminho_norm;

-- ---------------------------------------------------------------------------
-- 5. RLS — mesmo padrão das demais tabelas de produção
-- ---------------------------------------------------------------------------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['producao_categorias'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_autenticados', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO authenticated USING (true) WITH CHECK (true)',
      t || '_autenticados', t
    );
  END LOOP;
END $$;

-- ============================================================================
-- Pronto. Sincronize a árvore em Produção → Produtos antes de importar a
-- planilha: a importação usa producao_categorias para resolver categoria_id e,
-- com o filtro ligado, para descartar os produtos sem categoria.
-- ============================================================================
