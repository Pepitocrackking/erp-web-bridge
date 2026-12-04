import { expect, type Page } from "@playwright/test";

/** Busca en la tienda y espera a que la búsqueda llegue a la dirección (se aplica sin recargar la página). */
export async function searchProducts(page: Page, text: string) {
  await page.getByRole("searchbox", { name: "Buscar productos" }).fill(text);
  await page.getByRole("button", { name: "Buscar" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("q") ?? "").toBe(text.trim());
}
