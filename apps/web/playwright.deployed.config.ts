import { defineConfig, devices } from "@playwright/test";

/**
 * Pasada con navegador contra la web DESPLEGADA (Vercel + Supabase en la nube), en un teléfono emulado.
 * No levanta nada: usa la URL pública y las credenciales de la organización de pruebas.
 *
 *   node ../../scripts/run-with-secrets.mjs -- cmd /c pnpm exec playwright test -c playwright.deployed.config.ts
 *
 * Variables: WEB_URL (por defecto https://erp-web-bridge-web.vercel.app), BUYER_EMAIL/BUYER_PASSWORD y
 * ADMIN_EMAIL/ADMIN_PASSWORD. Antes conviene correr `scripts/smoke-deployed.mjs`, que deja el producto SMOKE-001.
 */
export default defineConfig({
  testDir: "./e2e-deployed",
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  outputDir: "test-results-deployed",
  use: {
    baseURL: process.env.WEB_URL ?? "https://erp-web-bridge-web.vercel.app",
    locale: "es-VE",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "telefono", use: { ...devices["Pixel 7"] } },
    // Escritorio: `--project=escritorio` (el recorrido de la Fase 17 y la prueba de la Fase 17 en pantalla grande).
    { name: "escritorio", use: { ...devices["Desktop Chrome"] }, grep: /Fase 17|recorrido/ },
  ],
});
