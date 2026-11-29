// Genera infra/saint-sandbox/init/02-seed.sql de forma determinista (PRNG con semilla fija).
// Uso: node infra/saint-sandbox/tools/gen-seed.mjs
// Datos ficticios de una distribuidora venezolana de consumo masivo. Solo ASCII, como suele venir en Saint.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SEED, CATEGORIES, DEPOTS, products, clients } from "./catalog.mjs";

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

// ---- Emisión de SQL --------------------------------------------------------
const out = [];
const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
out.push(
  "-- Sandbox de Saint: datos de ejemplo (GENERADO, no editar a mano).",
  "-- Regenerar con: node infra/saint-sandbox/tools/gen-seed.mjs",
  `-- Semilla fija ${SEED}; mismo resultado en cada generación. Datos ficticios.`,
  "-- Idempotente: cada tabla se carga solo si está vacía. Para restaurar el estado original usa scripts/saint-sandbox (reset).",
  "",
  "USE SAINT_DEMO;",
  "GO",
  "",
  "SET NOCOUNT ON;",
  "GO",
  ""
);
out.push("IF NOT EXISTS (SELECT 1 FROM dbo.SAINSTA)", "INSERT INTO dbo.SAINSTA (CodInst, Descrip) VALUES");
out.push(CATEGORIES.map(([c, d]) => `  (${q(c)}, ${q(d)})`).join(",\n") + ";", "GO", "");
out.push("IF NOT EXISTS (SELECT 1 FROM dbo.SADEPO)", "INSERT INTO dbo.SADEPO (CodUbic, Descrip) VALUES");
out.push(DEPOTS.map(([c, d]) => `  (${q(c)}, ${q(d)})`).join(",\n") + ";", "GO", "");

out.push("IF NOT EXISTS (SELECT 1 FROM dbo.SAPROD)", "BEGIN");
for (const part of chunks(products, 100)) {
  out.push("INSERT INTO dbo.SAPROD (CodProd, Descrip, CodInst, Costo, Precio1, Precio2, Precio3, Existen, Activo) VALUES");
  out.push(part.map((p) => `  (${q(p.code)}, ${q(p.desc)}, ${q(p.cod)}, ${p.cost.toFixed(4)}, ${p.p1.toFixed(4)}, ${p.p2.toFixed(4)}, ${p.p3.toFixed(4)}, ${p.stock.reduce((a, b) => a + b, 0).toFixed(3)}, ${p.active})`).join(",\n") + ";");
}
out.push("END", "GO", "");

out.push("IF NOT EXISTS (SELECT 1 FROM dbo.SAEXIS)", "BEGIN");
const exis = products.flatMap((p) => DEPOTS.map(([dep], i) => `  (${q(p.code)}, ${q(dep)}, ${p.stock[i].toFixed(3)})`));
for (const part of chunks(exis, 500)) {
  out.push("INSERT INTO dbo.SAEXIS (CodProd, CodUbic, Existen) VALUES", part.join(",\n") + ";");
}
out.push("END", "GO", "");

out.push("IF NOT EXISTS (SELECT 1 FROM dbo.SACLIE)", "INSERT INTO dbo.SACLIE (CodClie, Descrip, ID3, LimiteCred, Saldo, Activo) VALUES");
out.push(clients.map((c) => `  (${q(c.code)}, ${q(c.desc)}, ${q(c.rif)}, ${c.limit.toFixed(2)}, ${c.saldo.toFixed(2)}, ${c.active})`).join(",\n") + ";", "GO", "");

const here = dirname(fileURLToPath(import.meta.url));
const target = join(here, "..", "init", "02-seed.sql");
writeFileSync(target, out.join("\n"), "utf8");
console.log(`02-seed.sql: ${products.length} productos, ${CATEGORIES.length} categorias, ${DEPOTS.length} depositos, ${clients.length} clientes`);
