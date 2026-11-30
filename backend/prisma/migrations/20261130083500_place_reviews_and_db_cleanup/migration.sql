-- Drop unused legacy crawler tables and enums
DROP TABLE IF EXISTS "crawl_jobs" CASCADE;
DROP TABLE IF EXISTS "data_coverage" CASCADE;
DROP TYPE IF EXISTS "crawl_job_type_enum";
DROP TYPE IF EXISTS "crawl_job_status_enum";
DROP TYPE IF EXISTS "coverage_status_enum";

-- Simplify place_reviews schema (drop unused title, helpful_count, deleted_at; default empty images array)
DROP INDEX IF EXISTS "place_reviews_place_id_idx";

ALTER TABLE "place_reviews"
  DROP COLUMN IF EXISTS "title",
  DROP COLUMN IF EXISTS "helpful_count",
  DROP COLUMN IF EXISTS "deleted_at";

ALTER TABLE "place_reviews"
  ALTER COLUMN "images" SET DEFAULT ARRAY[]::TEXT[];

CREATE INDEX IF NOT EXISTS "place_reviews_place_id_created_at_idx"
  ON "place_reviews"("place_id", "created_at" DESC);

-- Upgrade trg_place_rating function to Weighted Average combining place_sources baseline + place_reviews
CREATE OR REPLACE FUNCTION public.fn_update_place_rating()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
DECLARE
  target_place_id UUID;
  src_count INT := 0;
  src_weighted_sum DOUBLE PRECISION := 0.0;
  usr_count INT := 0;
  usr_sum DOUBLE PRECISION := 0.0;
  total_count INT := 0;
BEGIN
  target_place_id := COALESCE(NEW.place_id, OLD.place_id);

  SELECT
    COALESCE(SUM(COALESCE(source_review_count, 0)), 0)::INT,
    COALESCE(SUM(COALESCE(source_rating, 0.0) * COALESCE(source_review_count, 0)), 0.0)
  INTO src_count, src_weighted_sum
  FROM place_sources
  WHERE place_id = target_place_id;

  SELECT
    COUNT(*)::INT,
    COALESCE(SUM(rating::DOUBLE PRECISION), 0.0)
  INTO usr_count, usr_sum
  FROM place_reviews
  WHERE place_id = target_place_id;

  total_count := src_count + usr_count;

  UPDATE places
  SET
    rating_avg = CASE
      WHEN total_count > 0 THEN ROUND(((src_weighted_sum + usr_sum) / total_count)::NUMERIC, 2)::DOUBLE PRECISION
      ELSE 0.0
    END,
    review_count = total_count,
    updated_at = CURRENT_TIMESTAMP
  WHERE id = target_place_id;

  RETURN NULL;
END;
$function$;
