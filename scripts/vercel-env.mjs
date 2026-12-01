#!/usr/bin/env node
// Fija variables de entorno de producción en un proyecto de Vercel (API REST, con `upsert`).
//
//   node scripts/run-with-secrets.mjs -- node scripts/vercel-env.mjs --project erp-web-bridge-api \
//        RATE_LIMIT_STORE=postgres  --secret DATABASE_URL  --public SUPABASE_JWT_ISSUER
//
//   CLAVE=valor        valor literal (no secreto), tipo «encrypted».
//   --public CLAVE     toma el valor de la variable de entorno CLAVE (la pone run-with-secrets), tipo «encrypted».
//   --secret CLAVE     igual, pero tipo «sensitive»: Vercel no vuelve a mostrar el valor.
//   --secret-as NOMBRE=ORIGEN   como --secret, pero con otro nombre en Vercel: toma el valor de la variable ORIGEN (p. ej.
//                      DATABASE_URL=API_DATABASE_URL pone en Vercel, como DATABASE_URL, la cadena del rol `erp_api`).
// Nunca imprime valores. Las variables solo aplican a despliegues NUEVOS: redespliega después.

async function main() {
const argv = process.argv.slice(2);
const token = process.env.VERCEL_TOKEN;
if (!token) {
  console.error("ERROR: falta VERCEL_TOKEN (ejecuta esto con run-with-secrets.mjs)");
  return 1;
}

const entries = [];
let project = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--project") project = argv[++i];
  else if (a === "--secret-as") {
    const spec = argv[++i] ?? "";
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=([A-Za-z_][A-Za-z0-9_]*)$/.exec(spec);
    if (!m) {
      console.error("ERROR: --secret-as espera NOMBRE=ORIGEN");
      return 1;
    }
    const value = process.env[m[2]];
    if (!value) {
      console.error(`ERROR: ${m[2]} no está en el entorno`);
      return 1;
    }
    entries.push({ key: m[1], value, type: "sensitive" });
  } else if (a === "--public" || a === "--secret") {
    const key = argv[++i];
    const value = process.env[key];
    if (!value) {
      console.error(`ERROR: ${key} no está en el entorno`);
      return 1;
    }
    entries.push({ key, value, type: a === "--secret" ? "sensitive" : "encrypted" });
  } else if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) {
    const eq = a.indexOf("=");
    entries.push({ key: a.slice(0, eq), value: a.slice(eq + 1), type: "encrypted" });
  } else {
    console.error(`ERROR: argumento no entendido: ${a}`);
    return 1;
  }
}
if (!project || entries.length === 0) {
  console.error("uso: vercel-env.mjs --project <nombre> CLAVE=valor | --public CLAVE | --secret CLAVE | --secret-as NOMBRE=ORIGEN ...");
  return 1;
}

const api = (method, route, body) =>
  fetch(`https://api.vercel.com${route}`, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => ({})) }));

const p = await api("GET", `/v9/projects/${project}`);
if (!p.json.id) {
  console.error(`ERROR: proyecto ${project} no encontrado (${p.status})`);
  return 1;
}
let failed = 0;
for (const e of entries) {
  const r = await api("POST", `/v10/projects/${p.json.id}/env?upsert=true`, { ...e, target: ["production"] });
  const ok = r.status < 300;
  if (!ok) failed++;
  console.log(`${e.key.padEnd(28)} ${e.type.padEnd(9)} ${r.status} ${ok ? "ok" : (r.json.error?.message ?? "error")}`);
}
return failed ? 1 : 0;
  return 0;
}

process.exitCode = await main();
