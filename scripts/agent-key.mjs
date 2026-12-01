#!/usr/bin/env node
// Rotación de la x-api-key de un agente (Fase 20.5). La corre quien opera la plataforma.
//
//   node scripts/agent-key.mjs rotate --org <slug> --out <archivo> [--grace 24h] [--force] [--db <url>]
//       Genera una clave nueva, la guarda en <archivo> (permiso solo del dueño; no sobreescribe) y la pone como actual.
//       La clave ANTERIOR sigue valiendo durante el plazo (--grace: 30m, 24h, 7d…; por defecto 24h; máximo 30d), para
//       que el agente no se corte mientras se actualiza su agent.yaml. Con --grace 0 la anterior deja de valer YA
//       (úsalo si se sospecha que se filtró). Si ya hay una rotación en curso se niega, salvo --force.
//       La clave nunca se muestra en pantalla (así no queda en un chat ni en un registro); con --print sí.
//   node scripts/agent-key.mjs status --org <slug>
//       Dice si hay una clave anterior vigente, hasta cuándo y cuándo la usó el agente por última vez
//       (si sigue usándola, el agente aún no migró a la nueva).
//   node scripts/agent-key.mjs revoke-previous --org <slug>
//       Revoca la clave anterior ahora (el agente ya migró).
//
// Pasos en el comercio: 1) rotate; 2) poner la clave nueva en agent.yaml (api.api_key; con `erp-agent config encrypt`
// queda cifrada) y reiniciar el servicio; 3) `status`: cuando el último uso de la anterior deje de avanzar,
// `revoke-previous` (o esperar el plazo). Base de datos: --db, o DATABASE_URL, o la de Supabase local.

import { createHash, randomBytes } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const DEFAULT_DB = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const MAX_GRACE_SECONDS = 30 * 86400;
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Una clave nueva: «erp_» y 32 bytes aleatorios en base64url (47 caracteres; el límite de la API es 256). */
export function generateKey() {
  return `erp_${randomBytes(32).toString("base64url")}`;
}

/** SHA-256 en hex: lo mismo que guarda la API (`hashApiKey`). */
export function hashKey(key) {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

/** «30m», «24h», «7d», «90s» o «0» → segundos. Lanza si no es válido o pasa de 30 días. */
export function parseGrace(text) {
  const m = /^(\d{1,6})(s|m|h|d)?$/.exec(String(text).trim());
  if (!m) throw new Error(`plazo no válido: «${text}» (ejemplos: 30m, 24h, 7d, 0)`);
  const n = Number(m[1]);
  if (n !== 0 && !m[2]) throw new Error(`plazo sin unidad: «${text}» (usa s, m, h o d)`);
  const secs = n * { s: 1, m: 60, h: 3600, d: 86400 }[m[2] ?? "s"];
  if (secs > MAX_GRACE_SECONDS) throw new Error("el plazo máximo es de 30 días");
  return secs;
}

/** Lee `--clave valor` y `--bandera`. Lo demás es un error: una errata no debe rotar la clave equivocada. */
export function parseArgs(argv) {
  const flags = new Set(["force", "print"]);
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const name = a.slice(2);
    if (flags.has(name)) out[name] = true;
    else if (["org", "out", "grace", "db"].includes(name)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`falta el valor de --${name}`);
      out[name] = v;
    } else throw new Error(`opción desconocida: --${name}`);
  }
  return out;
}

async function withDb(url, fn) {
  const { default: pg } = await import("pg");
  // La nube de Supabase pide TLS verificado (la raíz va en NODE_EXTRA_CA_CERTS); `sslmode` se maneja aquí.
  const u = new URL(url);
  const wantsSsl = u.searchParams.has("sslmode") && u.searchParams.get("sslmode") !== "disable";
  u.searchParams.delete("sslmode");
  const client = new pg.Client({
    connectionString: u.toString(),
    ...(wantsSsl ? { ssl: { rejectUnauthorized: true } } : {}),
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

const REASONS = {
  org_not_found: "no existe una organización con ese slug",
  rotation_in_progress:
    "ya hay una rotación en curso (la clave anterior sigue vigente). Espera a que venza, usa revoke-previous cuando el agente haya migrado o repite con --force",
  same_key: "la clave generada ya era la actual (no debería pasar)",
  invalid_grace: "plazo fuera de rango",
  invalid_hash: "hash no válido",
};
const explain = (err) => REASONS[String(err.message).trim()] ?? err.message;

export async function rotateKey(dbUrl, { slug, graceSeconds, force = false, key = generateKey() }) {
  const res = await withDb(dbUrl, (c) =>
    c.query("SELECT private.rotate_agent_key($1, $2, $3, $4) AS r", [slug, hashKey(key), graceSeconds, force]),
  );
  return { key, previousExpiresAt: res.rows[0].r.previous_expires_at };
}

export async function keyStatus(dbUrl, slug) {
  const { rows } = await withDb(dbUrl, (c) =>
    c.query(
      `SELECT is_active, api_key_rotated_at AS rotated_at,
              api_key_hash_previous IS NOT NULL AS has_previous,
              api_key_previous_expires_at AS expires_at, api_key_previous_last_used_at AS last_used
         FROM public.organizations WHERE slug = $1`,
      [slug],
    ),
  );
  return rows[0] ?? null;
}

const fmt = (d) => (d ? new Date(d).toISOString() : "nunca");

export async function main(argv) {
  const cmd = argv[0];
  let args;
  try {
    args = parseArgs(argv.slice(1));
  } catch (e) {
    console.error("error:", e.message);
    return 2;
  }
  const dbUrl = args.db ?? process.env.DATABASE_URL ?? DEFAULT_DB;
  if (!["rotate", "status", "revoke-previous"].includes(cmd)) {
    console.error("uso: agent-key.mjs rotate | status | revoke-previous   (ver la cabecera del archivo)");
    return 2;
  }
  if (!args.org || !SLUG.test(args.org)) {
    console.error("error: falta --org <slug> (minúsculas, números y guiones)");
    return 2;
  }

  if (cmd === "status") {
    const s = await keyStatus(dbUrl, args.org);
    if (!s) return console.error("error:", REASONS.org_not_found), 1;
    console.log(`Última rotación: ${fmt(s.rotated_at)}${s.is_active ? "" : "  (organización INACTIVA)"}`);
    if (!s.has_previous) console.log("Clave anterior: ninguna (solo vale la actual).");
    else if (new Date(s.expires_at) <= new Date())
      console.log(`Clave anterior: VENCIDA el ${fmt(s.expires_at)} (ya no vale; revoke-previous la limpia).`);
    else {
      console.log(`Clave anterior: VIGENTE hasta ${fmt(s.expires_at)}.`);
      console.log(`Último uso de la anterior: ${fmt(s.last_used)} ${s.last_used ? "(el agente aún no migró a la nueva)" : "(el agente no la ha usado desde la rotación)"}`);
    }
    return 0;
  }

  if (cmd === "revoke-previous") {
    const r = await withDb(dbUrl, (c) => c.query("SELECT private.revoke_previous_agent_key($1) AS ok", [args.org]));
    console.log(r.rows[0].ok ? "Clave anterior revocada: ya no vale." : "No había una clave anterior que revocar.");
    return 0;
  }

  // rotate
  if (!args.out && !args.print) {
    console.error("error: indica dónde guardar la clave nueva (--out <archivo>) o usa --print para verla en pantalla");
    return 2;
  }
  let graceSeconds;
  try {
    graceSeconds = parseGrace(args.grace ?? "24h");
  } catch (e) {
    console.error("error:", e.message);
    return 2;
  }
  // Primero se guarda la clave y DESPUÉS se rota: si el archivo no se puede escribir (ya existe, sin permiso) no se
  // toca nada, y si la base falla se borra el archivo. Nunca queda una clave puesta en la base que nadie conozca.
  const key = generateKey();
  if (args.out) {
    try {
      writeFileSync(args.out, key + "\n", { flag: "wx", mode: 0o600 });
    } catch (e) {
      console.error(`error: no se pudo guardar la clave en ${args.out} (${e.code ?? e.message}); no se rotó nada`);
      return 1;
    }
  }
  let result;
  try {
    result = await rotateKey(dbUrl, { slug: args.org, graceSeconds, force: Boolean(args.force), key });
  } catch (e) {
    if (args.out) rmSync(args.out, { force: true });
    console.error("error:", explain(e));
    return 1;
  }
  result.key = key;
  if (args.print) console.log(result.key);
  console.log(`Clave rotada para «${args.org}».`);
  if (args.out) console.log(`La clave nueva está en ${args.out} (solo la lee su dueño). Bórrala cuando la hayas copiado a agent.yaml.`);
  if (result.previousExpiresAt) console.log(`La anterior sigue valiendo hasta ${fmt(result.previousExpiresAt)}.`);
  else console.log("La anterior YA NO vale: el agente está sin conexión hasta que se actualice su agent.yaml.");
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error("error:", err.message);
      process.exit(1);
    },
  );
}
