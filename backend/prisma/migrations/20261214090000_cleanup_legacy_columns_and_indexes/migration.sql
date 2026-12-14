-- Safe schema cleanup: backfill canonical VI `name` + `translations` JSONB,
-- drop legacy `name_vi` and unused columns (`phone_number`, `merged_into`),
-- tighten `transit_hubs.hub_type` to enum, remove `GITHUB` from `auth_provider_enum`,
-- and drop redundant leftmost-prefix indexes.

-- 1. Backfill & canonicalize travel_areas (`name` -> Vietnamese, `translations` -> { vi, en })
UPDATE "travel_areas"
SET "translations" = jsonb_strip_nulls(
  COALESCE("translations", '{}'::jsonb) ||
  jsonb_build_object(
    'en', COALESCE("translations"->>'en', "name"),
    'vi', COALESCE("translations"->>'vi', "name_vi", "name")
  )
)
WHERE "translations" IS NULL
   OR NOT ("translations" ? 'en')
   OR NOT ("translations" ? 'vi');

UPDATE "travel_areas"
SET "name" = COALESCE("translations"->>'vi', "name_vi", "name");

ALTER TABLE "travel_areas" DROP COLUMN IF EXISTS "name_vi";

-- 2. Backfill & canonicalize categories (`name` -> Vietnamese, `translations` -> { vi, en })
UPDATE "categories"
SET "translations" = jsonb_strip_nulls(
  COALESCE("translations", '{}'::jsonb) ||
  jsonb_build_object(
    'en', COALESCE("translations"->>'en', "name"),
    'vi', COALESCE("translations"->>'vi', "name_vi", "name")
  )
)
WHERE "translations" IS NULL
   OR NOT ("translations" ? 'en')
   OR NOT ("translations" ? 'vi');

UPDATE "categories"
SET "name" = COALESCE("translations"->>'vi', "name_vi", "name");

ALTER TABLE "categories" DROP COLUMN IF EXISTS "name_vi";

-- 3. Drop unused columns (recreate active_places view around merged_into drop)
ALTER TABLE "users" DROP COLUMN IF EXISTS "phone_number";
DROP VIEW IF EXISTS "public"."active_places";
ALTER TABLE "places" DROP CONSTRAINT IF EXISTS "places_merged_into_fkey";
ALTER TABLE "places" DROP COLUMN IF EXISTS "merged_into";
CREATE OR REPLACE VIEW "public"."active_places" AS
  SELECT * FROM "public"."places"
  WHERE "deleted_at" IS NULL
    AND "status" != 'DUPLICATE';

-- 4. Remove unused GITHUB value from auth_provider_enum safely
UPDATE "user_identities"
SET "provider" = 'LOCAL'
WHERE "provider"::text = 'GITHUB';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_enum e
    JOIN pg_type t ON e.enumtypid = t.oid
    WHERE t.typname = 'auth_provider_enum' AND e.enumlabel = 'GITHUB'
  ) THEN
    CREATE TYPE "auth_provider_enum_new" AS ENUM ('LOCAL', 'GOOGLE', 'FACEBOOK');
    ALTER TABLE "user_identities"
      ALTER COLUMN "provider" TYPE "auth_provider_enum_new"
      USING ("provider"::text::"auth_provider_enum_new");
    DROP TYPE "auth_provider_enum";
    ALTER TYPE "auth_provider_enum_new" RENAME TO "auth_provider_enum";
  END IF;
END $$;

-- 5. Convert transit_hubs.hub_type to transit_hub_type_enum
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'transit_hub_type_enum') THEN
    CREATE TYPE "transit_hub_type_enum" AS ENUM (
      'AIRPORT',
      'BUS_TERMINAL',
      'TRAIN_STATION',
      'FERRY_TERMINAL'
    );
  END IF;
END $$;

DROP INDEX IF EXISTS "transit_hubs_hub_type_idx";
ALTER TABLE "transit_hubs"
  ALTER COLUMN "hub_type" TYPE "transit_hub_type_enum"
  USING ("hub_type"::"transit_hub_type_enum");
CREATE INDEX IF NOT EXISTS "transit_hubs_hub_type_idx" ON "transit_hubs" ("hub_type");

-- 6. Drop leftmost-prefix & duplicate indexes
DROP INDEX IF EXISTS "places_area_id_idx";
DROP INDEX IF EXISTS "itineraries_creator_id_idx";
DROP INDEX IF EXISTS "place_images_place_id_idx";
DROP INDEX IF EXISTS "idx_places_location_gist";
