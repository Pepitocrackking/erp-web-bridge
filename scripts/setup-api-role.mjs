#!/usr/bin/env node
// Prepara en la NUBE el rol de base de datos de mínimos privilegios de la API (`erp_api`, Fase 20.6).
//
//   node scripts/run-with-secrets.mjs -- node scripts/setup-api-role.mjs [--rotate]
//
// La migración ..0900 crea el rol SIN contraseña (no puede entrar). Este script:
//   1. le pone una contraseña aleatoria (64 caracteres hexadecimales);
//   2. arma la cadena de conexión a partir de DATABASE_URL (la de administrador: cambia el usuario, p. ej.
//      `postgres.<ref>` → `erp_api.<ref>` en el pooler) y la guarda como API_DATABASE_URL en ~/.erp-bridge/secrets.env;
//   3. comprueba que entra como `erp_api` y que NO puede crear tablas.
// La contraseña NUNCA se muestra. Después: cárgala en Vercel con
//   node scripts/run-with-secrets.mjs -- node scripts/vercel-env.mjs --project erp-web-bridge-api --secret-as DATABASE_URL=API_DATABASE_URL
// y redespliega la API. `--rotate` genera otra contraseña (y hay que repetir esos dos pasos).

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { DEFAULT_ENV_FILE } from "./run-with-secrets.mjs";

export function apiUrlFrom(adminUrl, password) {
  const u = new URL(adminUrl);
  // Pooler de Supabase: el usuario lleva el id del proyecto (`postgres.<ref>`); en conexión directa, solo `postgres`.
  const dot = u.username.indexOf(".");
  u.username = dot >= 0 ? `erp_api${u.username.slice(dot)}` : "erp_api";
  u.password = password;
  return u.toString();
}

/** Reemplaza (o añade) `CLAVE=valor` en el texto de un archivo .env sin tocar el resto. */
export function upsertEnvLine(text, key, value) {
  const line = `${key}=${value}`;
  const re = new RegExp(`^${key}=.*$`, "m");
  if (re.test(text)) return text.replace(re, () => line);
  return text.replace(/\s*$/, "") + `\n${line}\n`;
}

async function connect(url) {
  const { default: pg } = await import("pg");
  const u = new URL(url);
  const wantsSsl = u.searchParams.has("sslmode") && u.searchParams.get("sslmode") !== "disable";
  u.searchParams.delete("sslmode");
  const client = new pg.Client({
    connectionString: u.toString(),
    ...(wantsSsl ? { ssl: { rejectUnauthorized: true } } : {}),
  });
  await client.connect();
  return client;
}

export async function main(argv, env = process.env, envFile = DEFAULT_ENV_FILE) {
  const adminUrl = env.DATABASE_URL;
  if (!adminUrl) {
    console.error("ERROR: falta DATABASE_URL (la de administrador). Ejecuta esto con run-with-secrets.mjs.");
    return 2;
  }
  if (env.API_DATABASE_URL && !argv.includes("--rotate")) {
    // ¿Ya está y sirve? Entonces no se toca nada.
    try {
      const c = await connect(env.API_DATABASE_URL);
      const who = (await c.query("SELECT current_user AS u")).rows[0].u;
      await c.end();
      if (who === "erp_api") {
        console.log("erp_api ya está configurado y la cadena API_DATABASE_URL funciona. Usa --rotate para cambiar la contraseña.");
        return 0;
      }
    } catch {
      console.log("API_DATABASE_URL existe pero no entra: se genera una contraseña nueva.");
    }
  }
  if (!existsSync(envFile)) {
    console.error(`ERROR: no existe ${envFile}`);
    return 2;
  }

  const admin = await connect(adminUrl);
  let password;
  try {
    const role = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'erp_api'");
    if (role.rowCount === 0) {
      console.error("ERROR: el rol erp_api no existe: aplica antes la migración 20261201000900_api_role.sql");
      return 1;
    }
    password = randomBytes(32).toString("hex");
    // Hexadecimal: no necesita escapes. ALTER ROLE no admite parámetros, por eso va en el texto.
    await admin.query(`ALTER ROLE erp_api WITH PASSWORD '${password}'`);
  } finally {
    await admin.end();
  }

  const apiUrl = apiUrlFrom(adminUrl, password);
  writeFileSync(envFile, upsertEnvLine(readFileSync(envFile, "utf8"), "API_DATABASE_URL", apiUrl));

  // Comprobación: entra como erp_api y no puede crear tablas ni leer usuarios.
  const c = await connect(apiUrl);
  try {
    const who = (await c.query("SELECT current_user AS u")).rows[0].u;
    let canCreate = true;
    let canReadUsers = true;
    await c.query("BEGIN");
    try {
      await c.query("CREATE TABLE public.__erp_api_check (a int)");
    } catch {
      canCreate = false;
    }
    await c.query("ROLLBACK");
    try {
      await c.query("SELECT 1 FROM auth.users LIMIT 1");
    } catch {
      canReadUsers = false;
    }
    if (who !== "erp_api" || canCreate || canReadUsers) {
      console.error(`ERROR: la comprobación falló (usuario=${who}, puede crear=${canCreate}, lee auth.users=${canReadUsers})`);
      return 1;
    }
  } finally {
    await c.end();
  }
  console.log(`Listo: erp_api entra, no puede crear tablas ni leer usuarios. API_DATABASE_URL guardada en ${envFile} (no se muestra).`);
  console.log("Siguiente: node scripts/run-with-secrets.mjs -- node scripts/vercel-env.mjs --project erp-web-bridge-api --secret-as DATABASE_URL=API_DATABASE_URL  y redesplegar la API.");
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
