import { expect, test, type Page } from "@playwright/test";

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`falta ${k} (ejecuta con run-with-secrets.mjs)`);
  return v;
};

async function login(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("Correo").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}

/** La página no se desborda en horizontal (señal clásica de un diseño roto en el teléfono). */
async function noHorizontalOverflow(page: Page) {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over, "desbordamiento horizontal en px").toBeLessThanOrEqual(1);
}

test.describe("web desplegada, en un teléfono", () => {
  test("un comprador entra, busca un producto, lo agrega y envía el pedido", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await login(page, need("BUYER_EMAIL"), need("BUYER_PASSWORD"));
    await expect(page).toHaveURL(/\/catalogo$/);
    await noHorizontalOverflow(page);

    await page.getByRole("searchbox", { name: "Buscar productos" }).fill("SMOKE-001");
    await page.getByRole("button", { name: "Buscar" }).click();
    const name = "Producto de prueba (humo)";
    await expect(page.getByRole("article", { name })).toBeVisible();
    await page.screenshot({ path: "test-results-deployed/01-catalogo.png" });

    const qty = page.getByLabel(`Cantidad de ${name}`);
    await expect(async () => {
      await qty.fill("3");
      await expect(qty).toHaveValue("3", { timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await page.getByRole("button", { name: `Agregar ${name} al carrito` }).click();

    await page.getByRole("link", { name: /^Carrito/ }).click();
    await expect(page.getByRole("heading", { name: "Tu carrito" })).toBeVisible();
    await expect(page.getByTestId("total-usd")).toHaveText("$ 4,50");
    await noHorizontalOverflow(page);
    await page.screenshot({ path: "test-results-deployed/02-carrito.png" });

    await page.getByRole("button", { name: "Confirmar pedido" }).click();
    await expect(page.getByRole("heading", { name: "Pedido recibido" })).toBeVisible();
    await page.screenshot({ path: "test-results-deployed/03-pedido.png" });

    expect(errors, "errores de JavaScript en la página").toEqual([]);
  });

  test("el administrador entra al panel y ve el estado en vivo", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await login(page, need("ADMIN_EMAIL"), need("ADMIN_PASSWORD"));
    // El login termina cuando la página sale de /login (hasta entonces la cookie de sesión no existe).
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto("/admin");
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("heading", { name: /Panel/ })).toBeVisible();
    await noHorizontalOverflow(page);
    await page.screenshot({ path: "test-results-deployed/04-admin.png" });
    expect(errors, "errores de JavaScript en la página").toEqual([]);
  });

  test("un anónimo no entra al panel ni al catálogo", async ({ page }) => {
    for (const path of ["/admin", "/catalogo", "/carrito"]) {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login/);
    }
  });
});
