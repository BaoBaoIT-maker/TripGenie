-- Ensure extensions required for multilingual trigram indexing
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- Add multilingual JSONB payload & pre-folded search_text column
ALTER TABLE "places" ADD COLUMN IF NOT EXISTS "translations" JSONB;
ALTER TABLE "places" ADD COLUMN IF NOT EXISTS "search_text" TEXT;

-- Computes folded search_text across canonical name + all localized names in translations JSONB
CREATE OR REPLACE FUNCTION compute_place_search_text(raw_name TEXT, trans JSONB)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  combined TEXT := COALESCE(raw_name, '');
  loc_name TEXT;
BEGIN
  IF trans IS NOT NULL AND jsonb_typeof(trans) = 'object' THEN
    FOR loc_name IN
      SELECT NULLIF(btrim(kv.value ->> 'name'), '')
      FROM jsonb_each(trans) AS kv
      WHERE jsonb_typeof(kv.value) = 'object'
    LOOP
      IF loc_name IS NOT NULL THEN
        combined := combined || ' ' || loc_name;
      END IF;
    END LOOP;
  END IF;

  RETURN NULLIF(
    btrim(
      regexp_replace(
        lower(replace(replace(unaccent(combined), 'đ', 'd'), 'Đ', 'd')),
        '\s+',
        ' ',
        'g'
      )
    ),
    ''
  );
END;
$$;

CREATE OR REPLACE FUNCTION trg_fn_places_sync_search_text()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.search_text := compute_place_search_text(NEW.name, NEW.translations);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_places_sync_search_text ON "places";
CREATE TRIGGER trg_places_sync_search_text
  BEFORE INSERT OR UPDATE OF name, translations ON "places"
  FOR EACH ROW
  EXECUTE FUNCTION trg_fn_places_sync_search_text();

-- Backfill existing places
UPDATE "places"
SET "search_text" = compute_place_search_text("name", "translations")
WHERE "search_text" IS NULL;

-- GIN trigram index for sub-5ms multilingual ILIKE matching
CREATE INDEX IF NOT EXISTS "idx_places_search_text_trgm"
  ON "places" USING gin ("search_text" gin_trgm_ops)
  WHERE ("deleted_at" IS NULL);
