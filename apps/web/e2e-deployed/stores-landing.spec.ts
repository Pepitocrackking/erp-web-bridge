import { expect, test } from "@playwright/test";

// Fase 25 contra la web DESPLEGADA: la portada lista la tienda de pruebas y un clic lleva a sus productos sin pedir
// cuenta; «Iniciar sesión» está arriba a la derecha. Sin credenciales: la portada es pública.
const slug = process.env.ORG_SLUG;

test.describe("Portada con las tiendas en la nube", () => {
  test.skip(!slug, "falta ORG_SLUG (ejecuta con run-with-secrets.mjs)");

  test("lista la tienda de pruebas y un clic lleva a sus productos, sin login", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { level: 1, name: "Pide en la tienda que quieras" }),
    ).toBeVisible();
    const card = page.locator(`a[data-testid="store-card"][href="/pedir/${slug}"]`);
    await expect(card).toBeVisible();
    await card.click();
    await expect(page).toHaveURL(new RegExp(`/pedir/${slug}$`));
    await expect(page.getByRole("link", { name: "Todas las tiendas" })).toBeVisible();
    await expect(page.getByLabel("Correo")).toHaveCount(0);
  });

  test("«Iniciar sesión» arriba a la derecha lleva al login", async ({ page }) => {
    await page.goto("/");
    const button = page.getByTestId("home-login");
    await expect(button).toBeVisible();
    const box = (await button.boundingBox())!;
    expect(box.y).toBeLessThan(80);
    expect(box.x + box.width).toBeGreaterThan(page.viewportSize()!.width * 0.7);
    await button.click();
    await expect(page).toHaveURL(/\/login$/);
  });
});
