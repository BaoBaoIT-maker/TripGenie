-- CreateEnum (ensure category enum exists on fresh DBs)
DO $$ BEGIN
  CREATE TYPE "banned_word_category_enum" AS ENUM ('PROFANITY', 'ADULT', 'SCAM', 'GAMBLING', 'OTHER');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable (ensure banned_words exists if prior db-push was not migrated)
CREATE TABLE IF NOT EXISTS "banned_words" (
  "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
  "word" VARCHAR(100) NOT NULL,
  "category" "banned_word_category_enum" NOT NULL DEFAULT 'PROFANITY',
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "notes" VARCHAR(255),
  "created_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "banned_words_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "banned_words_word_key" UNIQUE ("word"),
  CONSTRAINT "banned_words_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "banned_words_is_active_idx" ON "banned_words"("is_active");
CREATE INDEX IF NOT EXISTS "banned_words_category_idx" ON "banned_words"("category");
