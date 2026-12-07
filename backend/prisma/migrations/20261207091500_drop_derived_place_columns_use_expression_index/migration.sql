-- Ensure required extensions for multilingual trigram expression indexing
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

-- 1. Update PostGIS trigger BEFORE dropping name_normalized so INSERT/UPDATE never references dropped field
DROP TRIGGER IF EXISTS trg_places_location_name ON public.places;
DROP TRIGGER IF EXISTS trg_places_location ON public.places;

CREATE OR REPLACE FUNCTION public.fn_update_places_location()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.location := ST_SetSRID(ST_MakePoint(NEW.longitude, NEW.latitude), 4326);
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_places_location
  BEFORE INSERT OR UPDATE OF latitude, longitude ON public.places
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_update_places_location();

-- 2. Drop obsolete sync trigger, helper functions, and derived-column indexes
DROP TRIGGER IF EXISTS trg_places_sync_search_text ON public.places;
DROP FUNCTION IF EXISTS public.trg_fn_places_sync_search_text();
DROP FUNCTION IF EXISTS public.compute_place_search_text(TEXT, JSONB);
DROP INDEX IF EXISTS public.idx_places_search_text_trgm;
DROP INDEX IF EXISTS public.idx_places_name_norm_trgm;

-- 3. Drop dependent view, drop redundant derived columns from places, and recreate active_places cleanly
DROP VIEW IF EXISTS public.active_places;

ALTER TABLE public.places
  DROP COLUMN IF EXISTS search_text,
  DROP COLUMN IF EXISTS name_normalized;

CREATE OR REPLACE VIEW public.active_places AS
  SELECT * FROM public.places
  WHERE deleted_at IS NULL
    AND status != 'DUPLICATE';

-- 4. IMMUTABLE PL/pgSQL functions for Expression GIN Trigram Index (PL/pgSQL prevents planner inlining STABLE unaccent)
CREATE OR REPLACE FUNCTION public.immutable_unaccent_lower(input_text TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
STRICT
AS $$
BEGIN
  RETURN lower(
    replace(
      replace(public.unaccent('public.unaccent'::regdictionary, input_text), 'đ', 'd'),
      'Đ', 'd'
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.place_search_names(raw_name TEXT, trans JSONB)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
AS $$
DECLARE
  combined TEXT := btrim(regexp_replace(COALESCE(public.immutable_unaccent_lower(raw_name), ''), '\s+', ' ', 'g'));
  loc_name TEXT;
  norm_loc TEXT;
BEGIN
  IF trans IS NOT NULL AND jsonb_typeof(trans) = 'object' THEN
    FOR loc_name IN
      SELECT NULLIF(btrim(kv.value ->> 'name'), '')
      FROM jsonb_each(trans) AS kv
      WHERE jsonb_typeof(kv.value) = 'object'
    LOOP
      IF loc_name IS NOT NULL THEN
        norm_loc := btrim(regexp_replace(COALESCE(public.immutable_unaccent_lower(loc_name), ''), '\s+', ' ', 'g'));
        IF norm_loc <> '' AND position(norm_loc in combined) = 0 THEN
          combined := CASE WHEN combined = '' THEN norm_loc ELSE combined || ' ' || norm_loc END;
        END IF;
      END IF;
    END LOOP;
  END IF;
  RETURN combined;
END;
$$;

-- 5. Clean GIN Trigram indexes: accented name + functional multilingual folded search expression
CREATE INDEX IF NOT EXISTS idx_places_name_trgm
  ON public.places
  USING gin (name public.gin_trgm_ops)
  WHERE (deleted_at IS NULL);

CREATE INDEX IF NOT EXISTS idx_places_search_names_trgm
  ON public.places
  USING gin (public.place_search_names(name, translations) public.gin_trgm_ops)
  WHERE (deleted_at IS NULL);
