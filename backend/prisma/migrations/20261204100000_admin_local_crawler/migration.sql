-- Restore only the job tables required by the admin crawler after legacy cleanup.
DO $$ BEGIN
  CREATE TYPE crawl_job_type_enum AS ENUM ('REGION_CRAWL', 'PLACE_SYNC', 'EMBEDDING_GEN');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE crawl_job_status_enum AS ENUM ('PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS crawl_jobs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  job_type crawl_job_type_enum NOT NULL,
  status crawl_job_status_enum NOT NULL DEFAULT 'PENDING',
  area_id INT REFERENCES travel_areas(id) ON DELETE SET NULL ON UPDATE CASCADE,
  place_id UUID REFERENCES places(id) ON DELETE SET NULL ON UPDATE CASCADE,
  provider VARCHAR(50), params JSONB NOT NULL DEFAULT '{}', priority INT NOT NULL DEFAULT 5,
  total_items INT, processed_items INT NOT NULL DEFAULT 0,
  inserted_count INT NOT NULL DEFAULT 0, updated_count INT NOT NULL DEFAULT 0,
  duplicate_count INT NOT NULL DEFAULT 0, error_count INT NOT NULL DEFAULT 0,
  checkpoint JSONB NOT NULL DEFAULT '{}', scheduled_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at TIMESTAMPTZ, completed_at TIMESTAMPTZ, last_error TEXT,
  retry_count INT NOT NULL DEFAULT 0, max_retries INT NOT NULL DEFAULT 3,
  bullmq_job_id VARCHAR(255), created_by UUID REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS crawl_jobs_status_idx ON crawl_jobs(status);
CREATE INDEX IF NOT EXISTS crawl_jobs_job_type_idx ON crawl_jobs(job_type);
CREATE INDEX IF NOT EXISTS crawl_jobs_status_priority_scheduled_at_idx ON crawl_jobs(status,priority,scheduled_at);
CREATE INDEX IF NOT EXISTS crawl_jobs_area_id_idx ON crawl_jobs(area_id);

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "candidate_review_status_enum" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "candidate_import_status_enum" AS ENUM ('NOT_IMPORTED', 'IMPORTED', 'DUPLICATE', 'ERROR');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- AlterTable crawl_jobs
ALTER TABLE "crawl_jobs"
  ADD COLUMN IF NOT EXISTS "cancel_requested_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "active_attempt_id" VARCHAR(100);

-- CreateTable crawl_candidates
CREATE TABLE IF NOT EXISTS "crawl_candidates" (
  "id" UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  "job_id" UUID NOT NULL,
  "provider" VARCHAR(50) NOT NULL DEFAULT 'google_maps',
  "source_key" VARCHAR(255) NOT NULL,
  "raw_data" JSONB NOT NULL,
  "review_status" "candidate_review_status_enum" NOT NULL DEFAULT 'PENDING',
  "import_status" "candidate_import_status_enum" NOT NULL DEFAULT 'NOT_IMPORTED',
  "import_error" TEXT,
  "reviewed_by" UUID,
  "reviewed_at" TIMESTAMPTZ,
  "place_id" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "crawl_candidates_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "crawl_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "crawl_candidates_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "crawl_candidates_place_id_fkey" FOREIGN KEY ("place_id") REFERENCES "places"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- Unique and Indexes
CREATE UNIQUE INDEX IF NOT EXISTS "crawl_candidates_job_id_source_key_key" ON "crawl_candidates"("job_id", "source_key");
CREATE INDEX IF NOT EXISTS "crawl_candidates_job_id_review_status_idx" ON "crawl_candidates"("job_id", "review_status");
CREATE INDEX IF NOT EXISTS "crawl_candidates_job_id_import_status_idx" ON "crawl_candidates"("job_id", "import_status");
CREATE INDEX IF NOT EXISTS "crawl_candidates_job_id_created_at_idx" ON "crawl_candidates"("job_id", "created_at");
