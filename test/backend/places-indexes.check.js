/**
 * Self-check script for Places search indexes (pg_trgm, GiST, GIN)
 * Run: node test/backend/places-indexes.check.js
 */
const assert = require('assert');
const path = require('path');
require('../../backend/node_modules/dotenv').config({
  path: path.resolve(__dirname, '../../backend/.env'),
});
const { Client } = require('../../backend/node_modules/pg');

const REQUIRED_INDEXES = [
  'idx_places_name_trgm',
  'idx_places_search_names_trgm',
  'idx_places_address_trgm',
  'idx_places_desc_trgm',
  'idx_places_tags_gin',
  'idx_places_location_gist',
];

async function checkPlacesIndexes() {
  const dbUrl = process.env.DATABASE_URL;
  assert.ok(dbUrl, 'DATABASE_URL must be configured in backend/.env');

  const client = new Client({
    connectionString: dbUrl,
    ssl:
      dbUrl.includes('render.com') || dbUrl.includes('sslmode=require')
        ? { rejectUnauthorized: false }
        : undefined,
  });
  await client.connect();

  try {
    // 0. Verify redundant derived columns were cleanly dropped from places
    const colRes = await client.query(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'places'
    `);
    const colNames = new Set(colRes.rows.map((r) => r.column_name));
    assert.ok(!colNames.has('name_normalized'), 'places.name_normalized must be dropped');
    assert.ok(!colNames.has('search_text'), 'places.search_text must be dropped');
    console.log('✓ Confirmed places has neither name_normalized nor search_text columns.');

    // 1. Verify all 6 performance indexes exist
    const idxRes = await client.query(`
      SELECT indexname
      FROM pg_indexes
      WHERE tablename = 'places'
    `);
    const indexNames = new Set(idxRes.rows.map((r) => r.indexname));

    for (const reqIdx of REQUIRED_INDEXES) {
      assert.ok(
        indexNames.has(reqIdx),
        `Required index ${reqIdx} must exist on table 'places'`,
      );
    }
    console.log('✓ All 6 required GIN Trigram & GiST indexes exist on places table.');

    // 2. Verify multilingual keyword search utilizes idx_places_name_trgm + idx_places_search_names_trgm
    await client.query('SET enable_seqscan = off');
    const kwPlanRes = await client.query(`
      EXPLAIN (FORMAT JSON)
      SELECT id, name
      FROM places p
      WHERE p.deleted_at IS NULL
        AND p.status = 'ACTIVE'
        AND (
          p.name ILIKE '%linh ung%'
          OR public.place_search_names(p.name, p.translations) ILIKE '%linh ung%'
          OR p.address ILIKE '%linh ung%'
          OR p.description ILIKE '%linh ung%'
          OR p.tags @> ARRAY['linh_ung']::text[]
        )
    `);
    const kwPlanText = JSON.stringify(kwPlanRes.rows[0]['QUERY PLAN'][0]);

    for (const ginIdx of [
      'idx_places_name_trgm',
      'idx_places_search_names_trgm',
      'idx_places_address_trgm',
      'idx_places_desc_trgm',
      'idx_places_tags_gin',
    ]) {
      assert.ok(
        kwPlanText.includes(ginIdx),
        `Keyword search plan must include GIN index ${ginIdx}`,
      );
    }

    const enExprPlanRes = await client.query(`
      EXPLAIN (FORMAT JSON)
      SELECT id, name
      FROM places p
      WHERE p.deleted_at IS NULL
        AND p.status = 'ACTIVE'
        AND public.place_search_names(p.name, p.translations) ILIKE '%marble mountains%'
    `);
    const enExprPlanText = JSON.stringify(enExprPlanRes.rows[0]['QUERY PLAN'][0]);
    assert.ok(
      enExprPlanText.includes('idx_places_search_names_trgm'),
      'English expression query must utilize idx_places_search_names_trgm',
    );
    console.log('✓ Keyword & multilingual expression searches utilize GIN expression index.');

    // 3. Verify amenity tag + description filter utilizes idx_places_tags_gin & idx_places_desc_trgm
    const amenityPlanRes = await client.query(`
      EXPLAIN (FORMAT JSON)
      SELECT id
      FROM places p
      WHERE p.deleted_at IS NULL
        AND (p.tags @> ARRAY['wifi']::text[] OR p.description ILIKE '%wifi%')
    `);
    const amenityPlanText = JSON.stringify(amenityPlanRes.rows[0]['QUERY PLAN'][0]);
    assert.ok(
      amenityPlanText.includes('idx_places_tags_gin') &&
        amenityPlanText.includes('idx_places_desc_trgm'),
      'Amenity filter must utilize both idx_places_tags_gin and idx_places_desc_trgm',
    );
    console.log('✓ Amenity filter plan utilizes idx_places_tags_gin + idx_places_desc_trgm.');

    // 4. Verify spatial bounding radius utilizes idx_places_location_gist
    const spatialPlanRes = await client.query(`
      EXPLAIN (FORMAT JSON)
      SELECT id
      FROM places p
      WHERE p.deleted_at IS NULL
        AND ST_DWithin(p.location, ST_SetSRID(ST_MakePoint(108.24, 16.07), 4326), 5000)
    `);
    const spatialPlanText = JSON.stringify(spatialPlanRes.rows[0]['QUERY PLAN'][0]);
    assert.ok(
      spatialPlanText.includes('idx_places_location_gist'),
      'Spatial ST_DWithin query must utilize idx_places_location_gist',
    );
    console.log('✓ Spatial ST_DWithin plan utilizes idx_places_location_gist.');
  } finally {
    await client.query('SET enable_seqscan = on');
    await client.end();
  }
}

checkPlacesIndexes()
  .then(() => {
    console.log('ALL CHECKS PASSED!');
    process.exit(0);
  })
  .catch((err) => {
    console.error('Check failed:', err);
    process.exit(1);
  });
