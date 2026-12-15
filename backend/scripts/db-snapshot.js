/**
 * Portable PostgreSQL Backup & Restore utility (pg + Node zlib, no pg_dump binary required).
 * Preserves PostGIS geography, pgvector embeddings, JSONB, arrays, enums, and SERIAL sequences.
 *
 * Usage:
 *   node scripts/db-snapshot.js --backup [--out=backups/tripgenie_baseline.json.gz]
 *   node scripts/db-snapshot.js --restore=backups/tripgenie_baseline.json.gz [--db="postgresql://..."]
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });
const { Client } = require('pg');

// Parent -> Child topological order so restore never violates FK constraints on managed Postgres.
const TABLE_ORDER = [
  '_prisma_migrations',
  'crawler_setup_migrations',
  'banned_words',
  'categories',
  'travel_areas',
  'transit_hubs',
  'users',
  'user_identities',
  'user_preferences',
  'places',
  'place_images',
  'place_sources',
  'place_reviews',
  'place_embeddings',
  'knowledge_documents',
  'knowledge_chunks',
  'community_groups',
  'itineraries',
  'itinerary_destinations',
  'itinerary_lodgings',
  'trip_groups',
  'group_members',
  'trip_invitations',
  'group_place_proposals',
  'group_place_votes',
  'community_posts',
  'post_comments',
  'post_likes',
  'collections',
  'collection_places',
  'ai_chat_sessions',
  'ai_chat_messages',
  'notifications',
  'content_reports',
  'audit_logs',
  'crawl_jobs',
  'crawl_candidates',
];

function createClient(connectionString) {
  const isLocal =
    connectionString.includes('localhost') ||
    connectionString.includes('127.0.0.1');
  return new Client({
    connectionString,
    ssl: isLocal ? undefined : { rejectUnauthorized: false },
  });
}

async function getColumnMeta(client, tableName) {
  const res = await client.query(
    `SELECT column_name, data_type, udt_name
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = $1
     ORDER BY ordinal_position`,
    [tableName],
  );
  return res.rows;
}

async function runBackup(client, outPath) {
  const existingTables = new Set(
    (
      await client.query(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
      )
    ).rows.map((r) => r.tablename),
  );

  const tables = {};
  for (const tbl of TABLE_ORDER) {
    if (!existingTables.has(tbl)) continue;
    const cols = await getColumnMeta(client, tbl);
    const selectExprs = cols.map((c) => {
      if (c.udt_name === 'vector') {
        return `"${c.column_name}"::text AS "${c.column_name}"`;
      }
      if (c.udt_name === 'geography' || c.udt_name === 'geometry') {
        return `ST_AsEWKT("${c.column_name}") AS "${c.column_name}"`;
      }
      return `"${c.column_name}"`;
    });

    const rowsRes = await client.query(
      `SELECT ${selectExprs.join(', ')} FROM "${tbl}"`,
    );
    tables[tbl] = {
      columns: cols,
      rows: rowsRes.rows,
    };
    console.log(`  [BACKUP] ${tbl}: ${rowsRes.rows.length} rows`);
  }

  const payload = {
    version: 1,
    createdAt: new Date().toISOString(),
    tables,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'));
  fs.writeFileSync(outPath, gz);
  console.log(
    `\nBackup saved: ${outPath} (${(gz.length / (1024 * 1024)).toFixed(2)} MB)`,
  );
}

async function runRestore(client, inPath) {
  if (!fs.existsSync(inPath)) {
    throw new Error(`Snapshot file not found: ${inPath}`);
  }
  const raw = zlib.gunzipSync(fs.readFileSync(inPath)).toString('utf8');
  const snapshot = JSON.parse(raw);
  const existingTables = new Set(
    (
      await client.query(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
      )
    ).rows.map((r) => r.tablename),
  );

  const targetTables = TABLE_ORDER.filter(
    (t) => existingTables.has(t) && snapshot.tables[t],
  );

  await client.query('BEGIN');
  try {
    if (targetTables.length > 0) {
      await client.query(
        `TRUNCATE TABLE ${targetTables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`,
      );
    }

    const BATCH = 200;
    for (const tbl of targetTables) {
      const { columns, rows } = snapshot.tables[tbl];
      if (!rows || rows.length === 0) continue;

      const colNames = columns.map((c) => c.column_name);
      for (let i = 0; i < rows.length; i += BATCH) {
        const slice = rows.slice(i, i + BATCH);
        const values = [];
        const placeholders = slice.map((row, rIdx) => {
          const base = rIdx * colNames.length;
          const casts = columns.map((col, cIdx) => {
            let val = row[col.column_name];
            if (
              val !== null &&
              val !== undefined &&
              (col.udt_name === 'jsonb' || col.udt_name === 'json')
            ) {
              val = JSON.stringify(val);
            }
            values.push(val);
            const param = `$${base + cIdx + 1}`;
            if (col.udt_name === 'vector') return `${param}::vector`;
            if (col.udt_name === 'geography') return `${param}::geography`;
            if (col.udt_name === 'geometry') return `${param}::geometry`;
            if (col.udt_name === 'jsonb') return `${param}::jsonb`;
            if (col.udt_name === 'json') return `${param}::json`;
            if (col.data_type === 'USER-DEFINED')
              return `${param}::"${col.udt_name}"`;
            return param;
          });
          return `(${casts.join(', ')})`;
        });

        await client.query(
          `INSERT INTO "${tbl}" (${colNames.map((c) => `"${c}"`).join(', ')}) VALUES ${placeholders.join(', ')}`,
          values,
        );
      }

      // Reset SERIAL sequence if table uses integer id sequence
      await client.query(
        `DO $$
         DECLARE seq TEXT := pg_get_serial_sequence('${tbl}', 'id');
         BEGIN
           IF seq IS NOT NULL THEN
             EXECUTE format('SELECT setval(%L, COALESCE((SELECT MAX(id) FROM "${tbl}"), 1), true)', seq);
           END IF;
         END $$;`,
      );

      console.log(`  [RESTORE] ${tbl}: ${rows.length} rows`);
    }

    await client.query('COMMIT');
    console.log('\nSnapshot restored successfully!');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const dbArg = args.find((a) => a.startsWith('--db='));
  const connectionString = dbArg
    ? dbArg.slice('--db='.length)
    : process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('Missing DATABASE_URL or --db="..."');
  }

  const isBackup = args.includes('--backup');
  const restoreArg = args.find((a) => a.startsWith('--restore='));
  if (!isBackup && !restoreArg) {
    throw new Error('Specify --backup or --restore=<path>');
  }

  const client = createClient(connectionString);
  await client.connect();
  try {
    if (isBackup) {
      const outArg = args.find((a) => a.startsWith('--out='));
      const stamp = new Date()
        .toISOString()
        .replace(/[-:T]/g, '')
        .slice(0, 15);
      const outPath = path.resolve(
        __dirname,
        '..',
        outArg ? outArg.slice('--out='.length) : `backups/tripgenie_${stamp}.json.gz`,
      );
      await runBackup(client, outPath);
    } else {
      const inPath = path.resolve(
        __dirname,
        '..',
        restoreArg.slice('--restore='.length),
      );
      await runRestore(client, inPath);
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('db-snapshot failed:', err.message);
  process.exit(1);
});
