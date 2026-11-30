#!/usr/bin/env node
// Conecta el planificador de la base (pg_cron + pg_net) con la API desplegada en Vercel (Fase 16).
//
//   node scripts/run-with-secrets.mjs -- node scripts/setup-tick.mjs [--api-url https://...] [--project erp-web-bridge-api]
//
// Qué hace, de forma idempotente y SIN imprimir ningún secreto:
//   1. Si `INTERNAL_TICK_SECRET` no está en ~/.erp-bridge/secrets.env, genera uno aleatorio de 64 caracteres y lo añade.
//   2. Lo sube a las variables de entorno de producción del proyecto de Vercel (tipo «sensitive»).
//   3. Guarda en Supabase Vault `internal_tick_secret` y `internal_api_url` (los lee private.call_internal_tick).
// Después hay que REDESPLEGAR la API (las variables de Vercel solo aplican a despliegues nuevos).
//
// Necesita en el entorno (los pone run-with-secrets.mjs): DATABASE_URL y VERCEL_TOKEN.

import { randomBytes } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const SECRETS_FILE = path.join(homedir(), ".erp-bridge", "secrets.env");
const CA_FILE = path.join(here, "..", "apps", "api", "certs", "supabase-root-2021-ca.crt");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

export function newSecret() {
  return randomBytes(32).toString("hex");
}

/** Devuelve el secreto del archivo; si no existe, lo genera y lo añade (sin imprimirlo). */
export function ensureSecret(file = SECRETS_FILE) {
  const text = readFileSync(file, "utf8");
  const m = text.match(/^INTERNAL_TICK_SECRET=(.+)$/m);
  if (m && m[1].trim().length >= 32) return { value: m[1].trim(), created: false };
  const value = newSecret();
  appendFileSync(file, `${text.endsWith("\n") ? "" : "\n"}INTERNAL_TICK_SECRET=${value}\n`);
  return { value, created: true };
}

async function vercel(token, method, route, body) {
  const r = await fetch(`https://api.vercel.com${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json };
}

async function main() {
  const apiUrl = arg("api-url", "https://erp-web-bridge-api.vercel.app").replace(/\/+$/, "");
  const projectName = arg("project", "erp-web-bridge-api");
  const token = process.env.VERCEL_TOKEN;
  const dbUrl = process.env.DATABASE_URL;
  if (!token) throw new Error("falta VERCEL_TOKEN (ejecuta esto con run-with-secrets.mjs)");
  if (!dbUrl) throw new Error("falta DATABASE_URL (ejecuta esto con run-with-secrets.mjs)");
  if (!apiUrl.startsWith("https://")) throw new Error("--api-url debe ser https");

  const { value: secret, created } = ensureSecret();
  console.log(created ? "secreto generado y guardado en secrets.env" : "secreto ya existente en secrets.env");

  // 2. Vercel
  const project = await vercel(token, "GET", `/v9/projects/${projectName}`);
  if (!project.json.id) throw new Error(`proyecto ${projectName} no encontrado (${project.status})`);
  const env = await vercel(token, "POST", `/v10/projects/${project.json.id}/env?upsert=true`, {
    key: "INTERNAL_TICK_SECRET",
    value: secret,
    type: "sensitive",
    target: ["production"],
  });
  console.log("Vercel INTERNAL_TICK_SECRET:", env.status, env.json.error?.message ?? "ok");
  if (env.status >= 300) throw new Error("no se pudo guardar la variable en Vercel");

  // 3. Vault de Supabase
  const url = new URL(dbUrl);
  url.searchParams.delete("sslmode");
  const client = new pg.Client({
    connectionString: url.toString(),
    ssl: { ca: readFileSync(CA_FILE, "utf8"), rejectUnauthorized: true },
  });
  await client.connect();
  try {
    for (const [name, value, description] of [
      ["internal_tick_secret", secret, "Secreto de /v1/internal/tick/* (pg_cron → API)"],
      ["internal_api_url", apiUrl, "URL pública de la API a la que llama pg_cron"],
    ]) {
      const existing = await client.query("SELECT id FROM vault.secrets WHERE name = $1", [name]);
      if (existing.rowCount) {
        await client.query("SELECT vault.update_secret($1, $2, $3, $4)", [existing.rows[0].id, value, name, description]);
      } else {
        await client.query("SELECT vault.create_secret($1, $2, $3)", [value, name, description]);
      }
      console.log("Vault", name, existing.rowCount ? "actualizado" : "creado");
    }
  } finally {
    await client.end();
  }
  console.log("Listo. Redespliega la API para que Vercel use el secreto: vercel deploy --prod --yes");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error("ERROR:", err.message);
    process.exit(1);
  });
}
