// Genera infra/chrystal-sandbox/init/02-seed.sql de forma determinista a partir del catálogo compartido con Saint
// y Odoo (infra/saint-sandbox/tools/catalog.mjs): los tres sandboxes tienen los mismos 311 productos y 48 clientes.
// Uso: node infra/chrystal-sandbox/tools/gen-seed.mjs
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CATEGORIES, clients, products } from "../../saint-sandbox/tools/catalog.mjs";

const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

const out = [
  "-- Sandbox supuesto de Chrystal: datos de ejemplo (GENERADO, no editar a mano).",
  "-- Regenerar con: node infra/chrystal-sandbox/tools/gen-seed.mjs",
  "-- Mismo catálogo que los sandboxes de Saint y Odoo. Datos ficticios.",
  "",
  "INSERT INTO categorias (id, nombre) VALUES",
  CATEGORIES.map(([c, d]) => `  (${q(c)}, ${q(d)})`).join(",\n") + ";",
  "",
];

for (const part of chunks(products, 100)) {
  out.push("INSERT INTO articulos (codigo, descripcion, id_categoria, costo, precio, existencia, activo) VALUES");
  out.push(
    part
      .map((p) => `  (${q(p.code)}, ${q(p.desc)}, ${q(p.cod)}, ${p.cost.toFixed(4)}, ${p.p1.toFixed(4)}, ${p.stock.reduce((a, b) => a + b, 0).toFixed(3)}, ${q(p.active ? "S" : "N")})`)
      .join(",\n") + ";",
  );
}
out.push("");
out.push("INSERT INTO clientes (codigo, razon_social, rif, limite_credito, saldo, activo) VALUES");
out.push(clients.map((c) => `  (${q(c.code)}, ${q(c.desc)}, ${q(c.rif)}, ${c.limit.toFixed(2)}, ${c.saldo.toFixed(2)}, ${q(c.active ? "S" : "N")})`).join(",\n") + ";");
out.push("");

// Datos fiscales de ejemplo (3 facturas con sus renglones y cuentas por cobrar): las pruebas comprueban que nada los toca.
const [a, b, c] = clients.filter((x) => x.active).slice(0, 3);
const [p1, p2] = products.filter((p) => p.active).slice(0, 2);
out.push(
  "INSERT INTO facturas (numero, cliente, fecha, monto, impuesto) VALUES",
  [a, b, c].map((cl, i) => `  ('F000${i + 1}', ${q(cl.code)}, '2026-11-0${i + 1}', ${(100 + i * 50).toFixed(2)}, ${(16 + i * 8).toFixed(2)})`).join(",\n") + ";",
  "INSERT INTO factura_items (numero, linea, articulo, cantidad, precio, total_linea) VALUES",
  [0, 1, 2].map((i) => `  ('F000${i + 1}', 1, ${q((i % 2 ? p2 : p1).code)}, 10.000, ${(10 + i).toFixed(4)}, ${(100 + i * 10).toFixed(2)})`).join(",\n") + ";",
  "INSERT INTO cuentas_por_cobrar (id, cliente, factura, vence, saldo) VALUES",
  [a, b, c].map((cl, i) => `  (${i + 1}, ${q(cl.code)}, 'F000${i + 1}', '2026-12-0${i + 1}', ${(116 + i * 58).toFixed(2)})`).join(",\n") + ";",
  "",
);

const here = dirname(fileURLToPath(import.meta.url));
writeFileSync(join(here, "..", "init", "02-seed.sql"), out.join("\n"), "utf8");
console.log(`02-seed.sql: ${products.length} articulos, ${CATEGORIES.length} categorias, ${clients.length} clientes`);
