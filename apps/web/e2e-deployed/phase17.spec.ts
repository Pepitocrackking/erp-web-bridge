import { expect, test, type Page } from "@playwright/test";

// Fase 17 contra la web DESPLEGADA, en un teléfono emulado: login claro, precio en vivo, «Mis pedidos»,
// avisos con estilo y cierre por inactividad. Credenciales: las de la organización de pruebas
// (run-with-secrets.mjs). No imprime ni guarda secretos.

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

test.describe("Fase 17 en la nube (teléfono)", () => {
  test("credenciales incorrectas: alerta clara, correo conservado y foco en la contraseña", async ({
    page,
  }) => {
    const email = need("BUYER_EMAIL");
    await login(page, email, "clave-equivocada-123");
    await expect(page.locator("form").getByRole("alert")).toHaveText(
      "Correo o contraseña incorrectos.",
    );
    await expect(page.getByLabel("Correo")).toHaveValue(email);
    await expect(page.getByLabel("Contraseña")).toBeFocused();
    await expect(page.getByLabel("Contraseña")).toHaveAttribute("aria-invalid", "true");

    // Un correo que no existe da exactamente el mismo mensaje (no revela cuentas).
    await login(page, "no-existe-17@example.test", "clave-equivocada-123");
    await expect(page.locator("form").getByRole("alert")).toHaveText(
      "Correo o contraseña incorrectos.",
    );
  });

  test("precio en vivo, aviso al agregar y «Mis pedidos»", async ({ page }) => {
    await login(page, need("BUYER_EMAIL"), need("BUYER_PASSWORD"));
    await expect(page).toHaveURL(/\/catalogo$/);

    await page.getByRole("searchbox", { name: "Buscar productos" }).fill("SMOKE-001");
    await page.getByRole("button", { name: "Buscar" }).click();
    const name = "Producto de prueba (humo)";
    const card = page.getByRole("article", { name });
    await expect(card).toBeVisible();

    const qty = page.getByLabel(`Cantidad de ${name}`);
    await expect(async () => {
      await qty.fill("4");
      await expect(card.getByTestId("live-total-usd")).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 10_000 });
    const unit = (await card.getByTestId("live-unit").innerText()).trim();
    const total = (await card.getByTestId("live-total-usd").innerText()).trim();
    expect(unit).toMatch(/^\$ \d/);
    expect(total).toMatch(/^\$ \d/);
    await qty.fill("");
    await expect(card.getByTestId("live-total-usd")).toHaveCount(0);
    await expect(page.getByRole("button", { name: `Agregar ${name} al carrito` })).toBeDisabled();
    await qty.fill("2");
    await page.getByRole("button", { name: `Agregar ${name} al carrito` }).click();
    await expect(page.getByText(`Agregado al carrito: 2 × ${name}`).first()).toBeVisible();

    await page.getByRole("link", { name: "Mis pedidos" }).click();
    await expect(page).toHaveURL(/\/pedidos$/);
    await expect(page.getByRole("heading", { name: "Mis pedidos" })).toBeVisible();
    // El humo dejó pedidos de prueba: al menos uno, con total en USD y Bs y un estado en español.
    const first = page.getByTestId("my-order").first();
    await expect(first).toBeVisible();
    await expect(first.getByTestId("my-order-total-usd")).toHaveText(/^\$ /);
    await expect(first.getByTestId("my-order-total-bs")).toHaveText(/^\(Bs\. /);
    await expect(first.getByTestId("my-order-status")).toHaveText(
      /^(Recibido|En revisión|Aprobado|Rechazado|Anulado|Con problemas)$/,
    );
    const over = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(over).toBeLessThanOrEqual(1);
    await page.screenshot({ path: "test-results-deployed/17-pedidos.png" });
  });

  test("cierre por inactividad: aviso a los 4:30 y cierre a los 5:00 (web desplegada)", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date() });
    await login(page, need("BUYER_EMAIL"), need("BUYER_PASSWORD"));
    await expect(page).toHaveURL(/\/catalogo$/);

    await page.clock.fastForward("04:35");
    await expect(page.getByTestId("idle-warning")).toBeVisible();
    await page.screenshot({ path: "test-results-deployed/17-aviso-inactividad.png" });
    await page.clock.fastForward("00:30");
    await expect(page).toHaveURL(/\/login\?motivo=inactividad$/);
    await expect(page.getByTestId("idle-notice")).toContainText(
      "Tu sesión se cerró por inactividad",
    );
    await page.screenshot({ path: "test-results-deployed/17-sesion-cerrada.png" });

    await page.goto("/catalogo");
    await expect(page).toHaveURL(/\/login$/);
  });

  test("el servidor cierra una sesión abandonada (cookie de actividad vencida)", async ({
    page,
    context,
    baseURL,
  }) => {
    await login(page, need("BUYER_EMAIL"), need("BUYER_PASSWORD"));
    await expect(page).toHaveURL(/\/catalogo$/);
    await context.addCookies([
      { name: "erpwb_activity", value: String(Date.now() - 6 * 60_000), url: baseURL! },
    ]);
    await page.goto("/catalogo");
    await expect(page).toHaveURL(/\/login\?motivo=inactividad$/);
  });

  test("«Vaciar carrito» pide confirmación con un diálogo de la app", async ({ page }) => {
    await login(page, need("BUYER_EMAIL"), need("BUYER_PASSWORD"));
    await expect(page).toHaveURL(/\/catalogo$/);
    const native: string[] = [];
    page.on("dialog", (d) => {
      native.push(d.message());
      void d.dismiss();
    });
    await page.getByRole("searchbox", { name: "Buscar productos" }).fill("SMOKE-001");
    await page.getByRole("button", { name: "Buscar" }).click();
    await page
      .getByRole("button", { name: "Agregar Producto de prueba (humo) al carrito" })
      .click();
    await page.goto("/carrito");
    await page.getByRole("button", { name: "Vaciar carrito" }).click();
    const dialog = page.getByRole("alertdialog", { name: "¿Vaciar el carrito?" });
    await expect(dialog).toBeVisible();
    await page.screenshot({ path: "test-results-deployed/17-confirmar.png" });
    await dialog.getByRole("button", { name: "Sí, vaciar" }).click();
    await expect(page.getByText("Tu carrito está vacío.")).toBeVisible();
    expect(native).toEqual([]);
  });
});
