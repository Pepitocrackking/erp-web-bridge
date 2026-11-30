#!/usr/bin/env node
// Crea (si falta) un proyecto de Vercel del monorepo y lo despliega a producción.
//
//   node scripts/run-with-secrets.mjs -- node scripts/vercel-deploy.mjs --project erp-web-bridge-web --root apps/web --framework nextjs
//   node scripts/run-with-secrets.mjs -- node scripts/vercel-deploy.mjs --project erp-web-bridge-api --root apps/api --framework none
//
// - Root Directory, Node 24 y «sin protección de despliegues» (la web y la API tienen su propia autenticación;
//   con la protección de Vercel, los navegadores de los compradores y los agentes recibirían un 401).
// - El despliegue se lanza desde la raíz del repositorio, con el proyecto elegido por variables de entorno
//   (VERCEL_PROJECT_ID / VERCEL_ORG_ID), así que no depende del enlace local `.vercel/`.
// - Las variables de entorno se fijan antes con vercel-env.mjs (las NEXT_PUBLIC_* se incrustan al compilar).

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
async function main() {
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const token = process.env.VERCEL_TOKEN;
const project = opt("project");
const rootDirectory = opt("root");
const framework = opt("framework") ?? "none";
if (!token || !project || !rootDirectory) {
  console.error("uso: vercel-deploy.mjs --project <nombre> --root <carpeta> [--framework nextjs|none]  (con run-with-secrets)");
  return 1;
}

const api = (method, route, body) =>
  fetch(`https://api.vercel.com${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));

let p = await api("GET", `/v9/projects/${project}`);
if (p.status === 404) {
  p = await api("POST", "/v11/projects", {
    name: project,
    framework: framework === "none" ? null : framework,
    rootDirectory,
    publicSource: false,
  });
  console.log("proyecto creado:", p.status, p.json.error?.message ?? "ok");
}
if (!p.json.id) {
  console.error("ERROR: no se pudo obtener el proyecto:", p.status, p.json.error?.message ?? "");
  return 1;
}
const fix = await api("PATCH", `/v9/projects/${p.json.id}`, { nodeVersion: "24.x", ssoProtection: null });
console.log("ajustes (Node 24, sin protección de despliegues):", fix.status, fix.json.error?.message ?? "ok");

const orgId = p.json.accountId;
const r = spawnSync("cmd", ["/c", "pnpm", "dlx", "vercel", "deploy", "--prod", "--yes"], {
  cwd: root,
  stdio: "inherit",
  env: { ...process.env, VERCEL_PROJECT_ID: p.json.id, VERCEL_ORG_ID: orgId },
});
return r.status ?? 1;
  return 0;
}

process.exitCode = await main();
