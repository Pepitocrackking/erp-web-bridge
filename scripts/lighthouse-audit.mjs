#!/usr/bin/env node
/**
 * Auditoría de Lighthouse (móvil) de las pantallas principales de la web: accesibilidad y PWA.
 *
 * Requisitos: la web en http://localhost:3100 y la API en :3001 (por ejemplo, `pnpm demo` o
 * `next start -p 3100`), la base con el seed (`pnpm db:reset`) y Chrome instalado (`CHROME_PATH`).
 * Usa Lighthouse 11 porque a partir de la 12 desaparece la categoría PWA. Para las pantallas con
 * sesión entra con Playwright y le pasa a Lighthouse la cookie; como la sesión se cierra a los 5 min
 * de inactividad, entra de nuevo antes de cada pantalla.
 *
 *   node scripts/lighthouse-audit.mjs [--out docs/evidence/phase-17-lighthouse.json] [--base http://localhost:3100]
 *   node scripts/lighthouse-audit.mjs --path /pedir/mi-tienda [--categories accessibility,performance,best-practices,pwa]
 *
 * Con `--path` mide solo esa pantalla pública (sin sesión) y con `--categories` elige qué medir (por defecto,
 * accesibilidad y PWA). Cada categoría pedida debe sacar 90 o más; PWA, 100.
 *
 * Código de salida: 0 si todas cumplen (accesibilidad >= 90 y PWA 100), 1 si alguna no, 2 si no se pudo medir.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = arg("--base", "http://localhost:3100");
const OUT = arg("--out", null);
const CATEGORIES = arg("--categories", "accessibility,pwa");
const ONLY_PATH = arg("--path", null);
const MIN_A11Y = 0.9;
const PASSWORD = "demo1234";
const CUSTOMER = "cliente@demo-saint.test";
const ADMIN = "admin@demo-saint.test";

const ALL_PAGES = [
  { path: "/login", user: null, name: "Entrar" },
  { path: "/registro", user: null, name: "Crear cuenta" },
  { path: "/catalogo", user: CUSTOMER, name: "Catálogo (comprador)" },
  { path: "/carrito", user: CUSTOMER, name: "Carrito" },
  { path: "/pedidos", user: CUSTOMER, name: "Mis pedidos" },
  { path: "/admin", user: ADMIN, name: "Panel" },
  { path: "/admin/solicitudes", user: ADMIN, name: "Solicitudes de acceso" },
  { path: "/admin/precios", user: ADMIN, name: "Precios y listas" },
  { path: "/admin/notificaciones", user: ADMIN, name: "Avisos por WhatsApp (panel)" },
];

const PAGES = ONLY_PATH ? [{ path: ONLY_PATH, user: null, name: ONLY_PATH }] : ALL_PAGES;

const chromePath =
  process.env.CHROME_PATH ??
  ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "/usr/bin/google-chrome"].find(
    (p) => {
      try {
        readFileSync(p);
        return true;
      } catch {
        return false;
      }
    },
  );
if (!chromePath) {
  console.error("No se encontró Chrome: define CHROME_PATH.");
  process.exit(2);
}

// Playwright vive en apps/web (devDependency de la web).
const requireFromWeb = createRequire(join(root, "apps", "web", "package.json"));
const { chromium } = requireFromWeb("@playwright/test");

/** Entra con Playwright y devuelve el encabezado `Cookie` de esa sesión. */
async function sessionCookie(email) {
  const browser = await chromium.launch({ executablePath: chromePath });
  try {
    const page = await browser.newPage();
    await page.goto(`${BASE}/login`);
    await page.getByLabel("Correo").fill(email);
    await page.getByLabel("Contraseña").fill(PASSWORD);
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await page.waitForURL(/\/catalogo$/, { timeout: 30_000 });
    const cookies = await page.context().cookies(BASE);
    return cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  } finally {
    await browser.close();
  }
}

function lighthouse(url, cookie, file) {
  const flags = [
    "dlx",
    "lighthouse@11",
    url,
    `--only-categories=${CATEGORIES}`,
    "--output=json",
    `--output-path=${file}`,
    "--quiet",
    '--chrome-flags="--headless=new --no-sandbox"',
  ];
  if (cookie) {
    // Por archivo: el entrecomillado de un JSON en la línea de comandos falla en Windows.
    const headersFile = `${file}.headers.json`;
    writeFileSync(headersFile, JSON.stringify({ Cookie: cookie }), { mode: 0o600 });
    flags.push(`--extra-headers=${headersFile}`);
  }
  try {
    execFileSync("pnpm", flags, {
      stdio: ["ignore", "ignore", "inherit"],
      env: { ...process.env, CHROME_PATH: chromePath },
      shell: process.platform === "win32",
      timeout: 240_000,
    });
  } catch (error) {
    // El mensaje original incluye la línea de comandos (y con ella la cookie): no se propaga.
    throw new Error(`Lighthouse terminó con error (código ${error.status ?? "?"})`);
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

const workdir = join(tmpdir(), `erpwb-lighthouse-${Date.now()}`);
mkdirSync(workdir, { recursive: true });

const results = [];
for (const [i, page] of PAGES.entries()) {
  process.stderr.write(`[${i + 1}/${PAGES.length}] ${page.path} … `);
  try {
    const cookie = page.user ? await sessionCookie(page.user) : null;
    const report = lighthouse(`${BASE}${page.path}`, cookie, join(workdir, `r${i}.json`));
    const a11y = report.categories.accessibility?.score ?? null;
    const pwa = report.categories.pwa?.score ?? null;
    const extra = Object.fromEntries(
      ["performance", "best-practices"]
        .filter((c) => report.categories[c])
        .map((c) => [c, report.categories[c].score]),
    );
    const failed = Object.values(report.audits)
      .filter((a) => a.score !== null && a.score < 1 && a.scoreDisplayMode !== "informative")
      .filter((a) =>
        Object.values(report.categories)
          .flatMap((c) => c.auditRefs)
          .map((r) => r.id)
          .includes(a.id),
      )
      .map((a) => ({
        id: a.id,
        title: a.title,
        score: a.score,
        items: (a.details?.items ?? []).slice(0, 5).map((it) => it.node?.snippet ?? it.node?.selector ?? ""),
      }));
    results.push({ ...page, finalUrl: report.finalDisplayedUrl, a11y, pwa, extra, failed });
    const more = Object.entries(extra)
      .map(([k, v]) => `${k} ${Math.round(v * 100)}`)
      .join(", ");
    process.stderr.write(
      `accesibilidad ${a11y === null ? "n/d" : Math.round(a11y * 100)}, PWA ${pwa === null ? "n/d" : Math.round(pwa * 100)}${more ? `, ${more}` : ""}\n`,
    );
  } catch (error) {
    process.stderr.write(`ERROR: ${error.message}\n`);
    results.push({ ...page, error: String(error.message) });
  }
}

/** Una pantalla cumple si cada categoría medida llega a 90 (PWA, a 100). */
const meets = (r) =>
  !r.error &&
  (r.a11y === null || r.a11y === undefined || r.a11y >= MIN_A11Y) &&
  (r.pwa === null || r.pwa === undefined || r.pwa === 1) &&
  Object.values(r.extra ?? {}).every((v) => v >= MIN_A11Y);
const pct = (v) => (v === undefined || v === null ? "—" : String(Math.round(v * 100)));
const rows = results.map(
  (r) =>
    `| ${r.name} | \`${r.path}\` | ${pct(r.a11y)} | ${pct(r.pwa)} | ${pct(r.extra?.performance)} | ${pct(r.extra?.["best-practices"])} | ${meets(r) ? "sí" : "NO"} |`,
);
console.log(
  "| Pantalla | Ruta | Accesibilidad | PWA | Rendimiento | Buenas prácticas | Cumple |\n| --- | --- | --- | --- | --- | --- | --- |",
);
console.log(rows.join("\n"));
for (const r of results.filter((x) => x.failed?.length)) {
  console.log(`\n${r.name} (${r.path}):`);
  for (const f of r.failed) console.log(`  - ${f.id}: ${f.title} (${f.score}) ${f.items.join(" | ")}`);
}

if (OUT) {
  mkdirSync(dirname(resolve(root, OUT)), { recursive: true });
  writeFileSync(resolve(root, OUT), JSON.stringify({ date: new Date().toISOString(), results }, null, 2));
}
const bad = results.some((r) => !meets(r));
const errored = results.some((r) => r.error);
process.exit(errored ? 2 : bad ? 1 : 0);
