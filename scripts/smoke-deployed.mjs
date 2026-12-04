#!/usr/bin/env node
// Prueba de humo del sistema DESPLEGADO (Vercel + Supabase en la nube): recorre el flujo real de punta a punta.
//
//   node scripts/run-with-secrets.mjs -- node scripts/smoke-deployed.mjs [--web https://...] [--api https://...]
//
// Pasos (cada uno imprime ✔ o ✘; el código de salida es 1 si alguno falla):
//   1. La web y la API responden; la web trae las cabeceras de seguridad y NO ofrece el modo demo.
//   2. Sin sesión: la API da 401, los endpoints internos dan 404 y Supabase no deja leer productos.
//   3. Login real (Supabase Auth, firma ES256) del administrador y del comprador.
//   4. El agente (x-api-key) empuja un producto de prueba y el comprador lo ve en el catálogo (RLS).
//   5. La tasa de cambio vigente y el estado de los avisos de WhatsApp.
//   6. El comprador crea un pedido; el agente lo recoge como pendiente y lo confirma (como haría el ERP).
//   7. El administrador ve ese pedido.
//
// Deja datos de prueba en la organización de pruebas (un producto SMOKE-001 y un pedido confirmado). Nunca usa ni
// imprime secretos: salen del entorno que pone run-with-secrets.mjs.

import { createHash, randomUUID } from "node:crypto";

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const WEB = opt("web", "https://erp-web-bridge-web.vercel.app").replace(/\/+$/, "");
const API = opt("api", "https://erp-web-bridge-api.vercel.app").replace(/\/+$/, "");
const env = process.env;
const SUPABASE = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
const ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";

let failures = 0;
async function step(name, fn) {
  const started = performance.now();
  try {
    const detail = await fn();
    console.log(`✔ ${name} (${Math.round(performance.now() - started)} ms)${detail ? ` — ${detail}` : ""}`);
    return true;
  } catch (err) {
    failures++;
    console.log(`✘ ${name} — ${err.message}`);
    return false;
  }
}
function expect(cond, message) {
  if (!cond) throw new Error(message);
}
async function http(url, init = {}) {
  const res = await fetch(url, init);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* no es JSON */
  }
  return { status: res.status, headers: res.headers, text, json };
}
const jsonInit = (method, headers, body) => ({
  method,
  headers: { "content-type": "application/json", ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});

async function login(email, password) {
  const r = await http(
    `${SUPABASE}/auth/v1/token?grant_type=password`,
    jsonInit("POST", { apikey: ANON }, { email, password }),
  );
  expect(r.status === 200 && r.json?.access_token, `el login respondió ${r.status}`);
  const header = JSON.parse(Buffer.from(r.json.access_token.split(".")[0], "base64url").toString());
  return { token: r.json.access_token, alg: header.alg, userId: r.json.user?.id };
}

// Mismo cálculo que el agente Go y apps/web/lib/sync-hash.ts.
function productSyncHash(p) {
  const dec2 = (v) => ((Math.round(Math.abs(v) * 100) / 100) * Math.sign(v || 1)).toFixed(2);
  return createHash("sha256")
    .update([p.sku.trim(), dec2(p.price_usd), dec2(p.stock), p.name.trim()].join("\x1f"), "utf8")
    .digest("hex");
}

for (const k of [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "ADMIN_EMAIL",
  "ADMIN_PASSWORD",
  "BUYER_EMAIL",
  "BUYER_PASSWORD",
  "AGENT_API_KEY",
  "ORG_SLUG",
]) {
  if (!env[k]) {
    console.error(`ERROR: falta ${k} en el entorno (ejecuta esto con run-with-secrets.mjs)`);
    process.exit(1);
  }
}
console.log(`Web: ${WEB}\nAPI: ${API}\n`);

const ctx = {};
const SKU = "SMOKE-001";

// 1. Disponibilidad y cabeceras --------------------------------------------------------------------------------
await step("API /health responde ok", async () => {
  const r = await http(`${API}/health`);
  expect(r.status === 200 && r.json?.status === "ok", `respondió ${r.status}`);
  expect(r.headers.get("cache-control") === "no-store", "falta Cache-Control: no-store");
});
await step("Web /login responde, con cabeceras de seguridad y sin modo demo", async () => {
  const r = await http(`${WEB}/login`);
  expect(r.status === 200, `respondió ${r.status}`);
  expect(r.headers.get("x-frame-options") === "DENY", "falta X-Frame-Options");
  expect(r.headers.get("x-content-type-options") === "nosniff", "falta X-Content-Type-Options");
  expect(!r.text.includes("Administrador Demo"), "ofrece el acceso demo (DEMO_MODE debe ser false)");
});
await step("Web: /catalogo y /admin sin sesión redirigen a /login", async () => {
  for (const p of ["/catalogo", "/admin"]) {
    const res = await fetch(`${WEB}${p}`, { redirect: "manual" });
    expect(res.status >= 300 && res.status < 400, `${p} respondió ${res.status}`);
    expect(res.headers.get("location")?.includes("/login"), `${p} no redirige a /login`);
  }
});

await step("Web: la portada «/» responde sin sesión y ofrece «Iniciar sesión»", async () => {
  const r = await http(`${WEB}/`);
  expect(r.status === 200, `respondió ${r.status}`);
  expect(r.text.includes("Iniciar sesión"), "no ofrece «Iniciar sesión»");
});
await step("API: /v1/public/stores lista las tiendas sin credenciales y solo con slug, name y product_count", async () => {
  const r = await http(`${API}/v1/public/stores`);
  expect(r.status === 200, `respondió ${r.status}`);
  const stores = r.json?.stores;
  expect(Array.isArray(stores), "no devolvió `stores`");
  for (const store of stores) {
    expect(
      Object.keys(store).sort().join(",") === "name,product_count,slug",
      `una tienda trae campos de más: ${Object.keys(store).join(",")}`,
    );
  }
});

// 2. Sin sesión ------------------------------------------------------------------------------------------------
await step("Sin sesión: la API da 401 y la clave de agente falsa también", async () => {
  const org = "00000000-0000-4000-8000-000000000000";
  const a = await http(`${API}/v1/orgs/${org}/exchange-rate`);
  expect(a.status === 401, `exchange-rate sin sesión respondió ${a.status}`);
  const b = await http(`${API}/v1/agent/manifest?platform=windows-amd64`, {
    headers: { "x-api-key": "erp_clave_falsa" },
  });
  expect(b.status === 401, `clave falsa respondió ${b.status}`);
});
await step("Los endpoints internos no existen sin el secreto (404)", async () => {
  for (const job of ["rate", "alerts", "notifications"]) {
    const r = await http(`${API}/v1/internal/tick/${job}`, { method: "POST" });
    expect(r.status === 404, `${job} respondió ${r.status}`);
  }
});
await step("Anónimo no puede leer productos ni organizaciones en Supabase", async () => {
  for (const table of ["products", "organizations", "web_orders"]) {
    const r = await http(`${SUPABASE}/rest/v1/${table}?select=*&limit=1`, { headers: { apikey: ANON } });
    const empty = Array.isArray(r.json) && r.json.length === 0;
    expect(r.status === 401 || r.status === 403 || empty, `${table}: respondió ${r.status} con datos`);
  }
});

// 3. Login real ------------------------------------------------------------------------------------------------
await step("Login del administrador (JWT ES256)", async () => {
  ctx.admin = await login(env.ADMIN_EMAIL, env.ADMIN_PASSWORD);
  expect(ctx.admin.alg === "ES256", `firma ${ctx.admin.alg}, se esperaba ES256`);
});
await step("Login del comprador (JWT ES256)", async () => {
  ctx.buyer = await login(env.BUYER_EMAIL, env.BUYER_PASSWORD);
  expect(ctx.buyer.alg === "ES256", `firma ${ctx.buyer.alg}, se esperaba ES256`);
});
await step("La organización de pruebas es visible para el administrador", async () => {
  expect(ctx.admin, "sin sesión de administrador");
  const r = await http(`${SUPABASE}/rest/v1/organizations?select=id,name&slug=eq.${env.ORG_SLUG}`, {
    headers: { apikey: ANON, authorization: `Bearer ${ctx.admin.token}` },
  });
  expect(r.status === 200 && r.json?.length === 1, `respondió ${r.status} con ${r.json?.length} filas`);
  ctx.orgId = r.json[0].id;
});

// 4. El agente empuja un producto y el comprador lo ve ---------------------------------------------------------
await step("Agente: empuja un producto de prueba por la API pública", async () => {
  const product = { sku: SKU, name: "Producto de prueba (humo)", category: "Pruebas", price_usd: 1.5, stock: 1000 };
  const r = await http(
    `${API}/v1/sync/products`,
    jsonInit(
      "POST",
      { "x-api-key": env.AGENT_API_KEY },
      {
        batch_id: randomUUID(),
        sent_at: new Date().toISOString(),
        kind: "products",
        full_reconciliation: false,
        records: [{ ...product, active: true, sync_hash: productSyncHash(product) }],
      },
    ),
  );
  expect(r.status === 200, `respondió ${r.status}: ${r.text.slice(0, 160)}`);
  return `recibidos ${r.json.received}`;
});
await step("Comprador: ve el producto en el catálogo (RLS por organización)", async () => {
  expect(ctx.buyer, "sin sesión de comprador");
  const r = await http(`${SUPABASE}/rest/v1/products?select=erp_sku,name,price_usd&erp_sku=eq.${SKU}`, {
    headers: { apikey: ANON, authorization: `Bearer ${ctx.buyer.token}` },
  });
  expect(r.status === 200 && r.json?.length === 1, `respondió ${r.status} con ${r.json?.length} filas`);
});

// 5. Tasa y avisos ---------------------------------------------------------------------------------------------
await step("Tasa de cambio vigente", async () => {
  expect(ctx.orgId && ctx.admin, "sin organización o sesión");
  const r = await http(`${API}/v1/orgs/${ctx.orgId}/exchange-rate`, {
    headers: { authorization: `Bearer ${ctx.admin.token}` },
  });
  expect(r.status === 200, `respondió ${r.status}`);
  const rate = r.json?.rate_bs ?? r.json?.exchange_rate_bs;
  expect(Number(rate) > 0, `tasa inválida: ${JSON.stringify(r.json).slice(0, 120)}`);
  return `${rate} Bs/USD`;
});
await step("Estado de los avisos de WhatsApp", async () => {
  const r = await http(`${API}/v1/orgs/${ctx.orgId}/notifications/status`, {
    headers: { authorization: `Bearer ${ctx.admin.token}` },
  });
  expect(r.status === 200, `respondió ${r.status}`);
  expect(r.json?.configured === true, "WhatsApp no está configurado en la API desplegada");
  return `canal ${r.json.channel}`;
});

// 6. Pedido: comprador → API → agente --------------------------------------------------------------------------
await step("Comprador: crea un pedido por la API pública", async () => {
  expect(ctx.orgId && ctx.buyer, "sin organización o sesión");
  const r = await http(
    `${API}/v1/orgs/${ctx.orgId}/orders`,
    jsonInit("POST", { authorization: `Bearer ${ctx.buyer.token}` }, { items: [{ sku: SKU, quantity: 2 }], notes: "humo" }),
  );
  expect(r.status === 201, `respondió ${r.status}: ${r.text.slice(0, 200)}`);
  expect(r.json.status === "pending_sync", `estado ${r.json.status}`);
  ctx.orderId = r.json.id;
  return `total ${r.json.total_usd} USD`;
});
await step("Agente: recoge el pedido como pendiente y lo confirma", async () => {
  expect(ctx.orderId, "no hay pedido");
  const pending = await http(`${API}/v1/orders/pending?limit=500`, { headers: { "x-api-key": env.AGENT_API_KEY } });
  expect(pending.status === 200, `pending respondió ${pending.status}`);
  expect(pending.json.orders.some((o) => o.id === ctx.orderId), "el pedido no aparece entre los pendientes");
  const done = await http(
    `${API}/v1/orders/${ctx.orderId}/confirm`,
    jsonInit("POST", { "x-api-key": env.AGENT_API_KEY }, { erp_order_reference: `SMOKE-${Date.now()}` }),
  );
  expect(done.status === 200 && done.json.status === "synced_to_erp", `confirm respondió ${done.status}: ${done.text.slice(0, 160)}`);
});

// 7. Administrador ---------------------------------------------------------------------------------------------
await step("Administrador: ve el pedido, ya sincronizado", async () => {
  const r = await http(`${SUPABASE}/rest/v1/web_orders?select=id,status,erp_order_reference&id=eq.${ctx.orderId}`, {
    headers: { apikey: ANON, authorization: `Bearer ${ctx.admin.token}` },
  });
  expect(r.status === 200 && r.json?.length === 1, `respondió ${r.status} con ${r.json?.length} filas`);
  expect(r.json[0].status === "synced_to_erp", `estado ${r.json[0].status}`);
});

console.log(failures === 0 ? "\nTODO OK" : `\n${failures} paso(s) fallaron`);
process.exitCode = failures === 0 ? 0 : 1;
