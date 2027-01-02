/**
 * Apply supabase/schema.sql to the project in data/supabase-env.txt.
 *
 *   node scripts/apply-schema.mjs
 *
 * Idempotent — the DDL is `if not exists` / `drop policy if exists`.
 */
import { existsSync, readFileSync } from "node:fs";
import { Client } from "pg";

const ENV_PATH = process.env.SUPABASE_ENV_FILE ?? "data/supabase-env.txt";
const SQL_PATH = process.env.SUPABASE_SCHEMA ?? "supabase/schema.sql";

function readEnv(path) {
  const out = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const i = line.indexOf("=");
    if (i <= 0 || line.trimStart().startsWith("#")) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

const dbUrl = process.env.SUPABASE_DB_URL || (existsSync(ENV_PATH) && readEnv(ENV_PATH).SUPABASE_DB_URL);
if (!dbUrl) throw new Error("Set SUPABASE_DB_URL in the environment or the local Supabase file");
if (process.env.SUPABASE_DB_URL && process.argv.includes("--reset")) {
  throw new Error("Schema reset requires an explicit local configuration file");
}

const sql = readFileSync(SQL_PATH, "utf8");
const client = new Client({
  connectionString: dbUrl,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 20000,
  application_name: "laxdb-schema",
});

await client.connect();
try {
  if (process.argv.includes("--reset")) {
    // Destructive: for iterating on the schema before the tables hold anything worth keeping.
    // Editorial work lives in `overrides`, which is dropped too — never run this on a live project.
    const { rows: existing } = await client.query(`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'`);
    if (existing.length) {
      console.log(`--reset: dropping ${existing.map((r) => r.relname).join(", ")}`);
      await client.query(
        existing.map((r) => `drop table if exists public."${r.relname}" cascade`).join(";\n"),
      );
    }
  }
  await client.query("begin");
  await client.query("set local lock_timeout = '15s'");
  const { rows: [lock] } = await client.query(
    "select pg_try_advisory_xact_lock(hashtext('laxdb-refresh')) as acquired",
  );
  if (!lock.acquired) throw new Error("Another refresh is running");
  const upgrade = SQL_PATH === "supabase/schema.sql" && (await client.query(`
    select 1 from information_schema.columns where table_schema='public'
      and table_name='seasons' and column_name='pen' and data_type='integer'`)).rowCount;
  if (upgrade) {
    console.log("Upgrading penalty minutes and dependent views");
    await client.query(readFileSync("supabase/upgrade-minutes.sql", "utf8"));
  }
  await client.query(sql);
  if (upgrade) {
    await client.query(readFileSync("supabase/route-performance.sql", "utf8"));
    for (const view of ["league_board", "league_summary", "home_attackers", "searchable_players", "leader_lines"]) {
      await client.query(`refresh materialized view public."${view}"`);
    }
  }
  if (SQL_PATH === "supabase/schema.sql") {
    const columns = await client.query(`
      select table_name, column_name, data_type from information_schema.columns
      where table_schema = 'public' and (table_name, column_name, data_type) in (
        ('seasons', 'pen', 'numeric'), ('player_career', 'pen', 'numeric'),
        ('players', 'hometown', 'text'))`);
    if (columns.rowCount !== 3) throw new Error("Import column verification failed");
    console.log("Verified numeric season and career minutes and player hometown");
  }
  await client.query("commit");
  console.log(`applied ${SQL_PATH}`);
} catch (err) {
  await client.query("rollback");
  throw err;
}

const { rows } = await client.query(`
  select c.relname as table, c.reltuples::bigint as est
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' order by 1`);
for (const r of rows) console.log(`  table ${r.table.padEnd(12)} ~${r.est}`);

await client.end();
