#!/usr/bin/env node
// Aplica a una base de Postgres (la nube) las migraciones de `supabase/migrations` que aún no están registradas en
// `supabase_migrations.schema_migrations`, en orden y cada una en su propia transacción (BEGIN; sql; registro; COMMIT).
//
//   node scripts/run-with-secrets.mjs -- node scripts/db-migrate.mjs            # solo muestra qué falta
//   node scripts/run-with-secrets.mjs -- node scripts/db-migrate.mjs --apply    # las aplica
//
// Usa `DATABASE_URL` (la cadena de ADMINISTRADOR; la API conecta como `erp_api`, que no puede crear tablas) y
// `NODE_EXTRA_CA_CERTS` para el certificado del pooler. Nunca imprime la cadena de conexión.
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const apply = process.argv.includes("--apply");
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("ERROR: falta DATABASE_URL (ejecuta esto con run-with-secrets.mjs)");
  process.exit(1);
}
const { Client } = createRequire(join(root, "apps", "api", "package.json"))("pg");

const dir = join(root, "supabase", "migrations");
const files = readdirSync(dir)
  .filter((f) => /^\d{14}_.+\.sql$/.test(f))
  .sort();

const client = new Client({ connectionString: url });
await client.connect();
try {
  const done = new Set(
    (await client.query("select version from supabase_migrations.schema_migrations")).rows.map((r) => r.version),
  );
  const pending = files.filter((f) => !done.has(f.slice(0, 14)));
  console.log(`${done.size} migraciones registradas; ${pending.length} pendientes.`);
  for (const f of pending) console.log(`  - ${f}`);
  if (!apply || pending.length === 0) {
    if (!apply && pending.length > 0) console.log("(sin --apply no se cambia nada)");
    process.exit(0);
  }
  for (const f of pending) {
    const version = f.slice(0, 14);
    const name = f.slice(15, -4);
    const sql = readFileSync(join(dir, f), "utf8");
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query(
        "insert into supabase_migrations.schema_migrations (version, name, statements) values ($1, $2, $3)",
        [version, name, [sql]],
      );
      await client.query("COMMIT");
      console.log(`aplicada: ${f}`);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      console.error(`ERROR en ${f}: ${error.message}`);
      process.exit(1);
    }
  }
} finally {
  await client.end();
}
