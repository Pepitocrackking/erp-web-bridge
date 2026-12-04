import { execFileSync } from "node:child_process";
import { expect, type Page } from "@playwright/test";

/** Usuarios del seed (contraseña común). */
export const USERS = {
  customer: "cliente@demo-saint.test", // comprador del cliente C00001 (lista Mayorista, -10 %)
  admin: "admin@demo-saint.test", // owner de demo-saint
  staff: "staff@demo-saint.test",
  otherOrgAdmin: "admin@demo-mock.test", // owner de demo-mock
} as const;
export const PASSWORD = "demo1234";

/** Pila local: la clave anon es pública por diseño (la de `supabase start`, sin secretos). */
export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
export const ANON_KEY =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
export const API_URL = "http://localhost:3001";
/** Organización demo-saint del seed. */
export const DEMO_ORG_ID = "b0000000-0000-4000-8000-00000000000a";

export async function login(page: Page, email: string, password = PASSWORD) {
  await page.goto("/login");
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}

export async function loginAndOpenCatalog(page: Page, email: string) {
  await login(page, email);
  await expect(page).toHaveURL(/\/catalogo$/);
}

/** Ejecuta SQL en la base de Supabase local (contenedor de `pnpm db:start`) y devuelve la salida sin formato. */
export function psql(sql: string): string {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      "supabase_db_erp-web-bridge",
      "psql",
      "-U",
      "postgres",
      "-v",
      "ON_ERROR_STOP=1",
      "-t",
      "-A",
      "-q",
      "-c",
      sql,
    ],
    { encoding: "utf8" },
  ).trim();
}

/**
 * Abre el menú de la cuenta (esquina superior derecha de la tienda). Reintenta: si el clic llega antes de que la página
 * hidrate, no hace nada, y volver a pulsar lo abre.
 */
export async function openAccountMenu(page: Page) {
  const panel = page.getByTestId("account-panel");
  await expect(async () => {
    if (!(await panel.isVisible())) await page.getByRole("button", { name: "Mi cuenta" }).click();
    await expect(panel).toBeVisible({ timeout: 1000 });
  }).toPass();
}

/** Cierra la sesión desde donde esté: en las pantallas de la tienda «Salir» vive en el menú de la cuenta. */
export async function signOut(page: Page) {
  const exit = page.getByRole("button", { name: "Salir" });
  await expect(async () => {
    if (!(await exit.isVisible())) await page.getByRole("button", { name: "Mi cuenta" }).click();
    await expect(exit).toBeVisible({ timeout: 1000 });
  }).toPass();
  await exit.click();
}

/** Abre el panel lateral de categorías (la hamburguesa). Reintenta por la misma razón que `openAccountMenu`. */
export async function openCategories(page: Page) {
  const drawer = page.getByRole("dialog", { name: "Categorías" });
  await expect(async () => {
    if (!(await drawer.isVisible())) await page.getByRole("button", { name: "Categorías" }).click();
    await expect(drawer).toBeVisible({ timeout: 1000 });
  }).toPass();
  return drawer;
}

/**
 * Busca en la tienda y espera a que la búsqueda llegue a la dirección: ahora se aplica en el navegador (sin recargar la
 * página), así que un clic en «Buscar» ya no basta para saber que los resultados cambiaron.
 */
export async function searchProducts(page: Page, text: string, label = "Buscar productos") {
  await page.getByRole("searchbox", { name: label }).fill(text);
  await page.getByRole("button", { name: "Buscar" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("q") ?? "").toBe(text.trim());
}
