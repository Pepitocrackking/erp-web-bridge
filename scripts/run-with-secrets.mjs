#!/usr/bin/env node
// Ejecuta un comando con los secretos de un archivo en su entorno, SIN que aparezcan en la salida.
//
//   node scripts/run-with-secrets.mjs [--env <archivo>] -- <comando> [argumentos...]
//
// El archivo (por defecto ~/.erp-bridge/secrets.env, FUERA del repositorio) tiene líneas CLAVE=valor. Cada valor se
// pasa al comando como variable de entorno y, si aparece en lo que el comando imprime (stdout o stderr), se cambia por
// «***». Sirve para que un asistente, una bitácora o un registro de CI vean los resultados sin ver el token.
//
// No es una caja fuerte: quien pueda ejecutar comandos como tu usuario puede leer el archivo. Limita el daño con
// permisos mínimos en el token, rotación y revocación. Ver docs/secrets.md.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_ENV_FILE = path.join(homedir(), ".erp-bridge", "secrets.env");
export const MIN_SECRET_LENGTH = 6; // un valor más corto taparía texto corriente («1», «true»)

/** Lee CLAVE=valor (ignora líneas vacías y comentarios; quita comillas simples o dobles). */
export function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) out[key] = value;
  }
  return out;
}

/** Cambia por *** cada secreto (y su versión codificada para URL) que aparezca en el texto. */
export function redact(text, secrets) {
  let out = text;
  for (const s of secrets) {
    if (s.length < MIN_SECRET_LENGTH) continue;
    for (const variant of new Set([s, encodeURIComponent(s)])) out = out.split(variant).join("***");
  }
  return out;
}

/** Valores que hay que tapar: los de las claves que parecen secretos (token, clave, contraseña...) o todos si no hay ninguna. */
export function secretValues(env) {
  const sensitive = Object.entries(env).filter(([k]) => /TOKEN|SECRET|KEY|PASS|PWD|PIN/i.test(k));
  return (sensitive.length ? sensitive : Object.entries(env)).map(([, v]) => v).filter((v) => v.length >= MIN_SECRET_LENGTH);
}

/** Tapa por líneas completas: un secreto partido entre dos trozos de salida no se escapa. */
export function lineRedactor(write, secrets) {
  let pending = "";
  return {
    push(chunk) {
      pending += chunk;
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const l of lines) write(redact(l, secrets) + "\n");
    },
    end() {
      if (pending) write(redact(pending, secrets));
      pending = "";
    },
  };
}

export function parseArgs(argv) {
  const sep = argv.indexOf("--");
  const head = sep === -1 ? argv : argv.slice(0, sep);
  const command = sep === -1 ? [] : argv.slice(sep + 1);
  const i = head.indexOf("--env");
  return { envFile: i >= 0 ? head[i + 1] : DEFAULT_ENV_FILE, command };
}

async function main() {
  // Si quien lee la salida cierra la tubería (p. ej. `| head`), terminar en silencio en vez de caerse con EPIPE.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", (e) => { if (e.code === "EPIPE") process.exit(0); });
  const { envFile, command } = parseArgs(process.argv.slice(2));
  if (command.length === 0) {
    console.error("uso: node scripts/run-with-secrets.mjs [--env <archivo>] -- <comando> [argumentos...]");
    return 2;
  }
  let env;
  try {
    env = parseEnv(readFileSync(envFile, "utf8"));
  } catch (e) {
    console.error(`No se pudo leer ${envFile}: ${e.code ?? e.message}`);
    return 2;
  }
  const placeholder = Object.entries(env).find(([, v]) => /^PEGA_AQUI|^<.*>$/.test(v));
  if (placeholder) {
    console.error(`${placeholder[0]} en ${envFile} todavía tiene el texto de ejemplo: pega el valor real.`);
    return 2;
  }
  const secrets = secretValues(env);
  const child = spawn(command[0], command.slice(1), { env: { ...process.env, ...env }, stdio: ["inherit", "pipe", "pipe"], shell: process.platform === "win32" && /\.(cmd|bat)$/i.test(command[0]) });
  const out = lineRedactor((s) => process.stdout.write(s), secrets);
  const err = lineRedactor((s) => process.stderr.write(s), secrets);
  child.stdout.setEncoding("utf8").on("data", (c) => out.push(c));
  child.stderr.setEncoding("utf8").on("data", (c) => err.push(c));
  return new Promise((resolve) => {
    child.on("error", (e) => {
      console.error(redact(`No se pudo ejecutar ${command[0]}: ${e.message}`, secrets));
      resolve(127);
    });
    child.on("close", (code) => {
      out.end();
      err.end();
      resolve(code ?? 1);
    });
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(await main());
