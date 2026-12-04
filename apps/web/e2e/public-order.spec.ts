import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { openCategories, psql, searchProducts } from "./helpers";

/**
 * Fase 22.3: la página pública `/pedir/<slug>`, sin iniciar sesión, de punta a punta (navegador → Next → API → base).
 * Crea y borra su propia tienda (e2e-pedir). El borrador hacia Saint con el agente real es la 22.5.
 */
const SLUG = "e2e-pedir";
const GENERIC = "CF-E2E";
const SAINT = "C-SAINT-E2E";
const SAINT_NAME = "Distribuidora Secreta E2E C.A.";
const HELP = "+582869990000";

const one = (sql: string) => psql(sql).trim();
const orders = () =>
  psql(
    `select channel || '|' || c.erp_customer_code || '|' || coalesce(w.contact_name,'') || '|' || coalesce(w.contact_phone,'') || '|' || coalesce(w.contact_document,'') || '|' || w.total_usd
       from public.web_orders w join public.b2b_customers c on c.id = w.customer_id
      where w.org_id = (select id from public.organizations where slug = '${SLUG}') order by w.created_at`,
  )
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** Un navegador nuevo trae el carrito vacío: agrega productos desde el catálogo y abre «Mi pedido». */
async function openOrderWith(page: Page, lines: Array<[name: string, quantity: number]>) {
  await page.goto(`/pedir/${SLUG}`);
  await page.waitForLoadState("networkidle"); // hidratación terminada antes de escribir cantidades
  for (const [name, quantity] of lines) {
    await page.getByLabel(`Cantidad de ${name}`).fill(String(quantity));
    await page.getByRole("button", { name: `Agregar ${name} al pedido` }).click();
  }
  await page.getByTestId("cart-link").click();
  await expect(page.getByTestId("total-usd")).toBeVisible();
}

function cleanup() {
  psql(`delete from public.organizations where slug = '${SLUG}'`);
}

test.describe.serial("Fase 22.3: pedir sin cuenta en /pedir/<slug>", () => {
  test.beforeAll(() => {
    cleanup();
    const key = randomBytes(16).toString("hex");
    psql(`insert into public.organizations (name, slug, erp_type, api_key_hash, exchange_rate_bs)
          values ('Bodega E2E', '${SLUG}', 'mock', encode(extensions.digest('${key}','sha256'),'hex'), 40)`);
    const org = `(select id from public.organizations where slug = '${SLUG}')`;
    psql(`insert into public.products (org_id, erp_sku, name, category, price_usd, stock, sync_hash) values
            (${org}, 'HAR-1', 'Harina de maíz', 'Víveres', 10, 50, 'h'),
            (${org}, 'ACE-1', 'Aceite de girasol', 'Víveres', 25.5, 0, 'h'),
            (${org}, 'JAB-1', 'Jabón de baño', 'Limpieza', 3, 8, 'h')`);
    psql(`insert into public.b2b_customers (org_id, erp_customer_code, tax_id, business_name, credit_limit_usd, current_debt_usd) values
            (${org}, '${GENERIC}', 'J-000000000', 'CONSUMIDOR FINAL', 0, 0),
            (${org}, '${SAINT}', 'J-30.555.444-1', '${SAINT_NAME}', 0, 900)`);
    psql(`insert into public.public_order_settings (org_id, enabled, customer_id, help_phone)
          values (${org}, true, (select id from public.b2b_customers where erp_customer_code = '${GENERIC}' and org_id = ${org}), '${HELP}')`);
  });
  test.afterAll(cleanup);

  test("sin iniciar sesión se ve la tienda, la tasa, los precios en USD y Bs y el enlace de ayuda", async ({
    page,
  }) => {
    const response = await page.goto(`/pedir/${SLUG}`);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(new RegExp(`/pedir/${SLUG}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Bodega E2E" })).toBeVisible();
    await expect(page.getByTestId("rate")).toContainText("40,00");
    const card = page.getByRole("article", { name: "Harina de maíz" });
    await expect(card.getByTestId("price-usd")).toHaveText(/10,00/);
    await expect(card.getByTestId("price-bs")).toHaveText(/400,00/);
    await expect(page.getByRole("article", { name: "Aceite de girasol" })).toContainText("Agotado");
    const help = page.getByTestId("help-link");
    await expect(help).toHaveAttribute("href", /^https:\/\/wa\.me\/582869990000\?text=/);
    await expect(help).toHaveAttribute("rel", /noopener/);
  });

  test("busca, filtra por categoría y por existencias", async ({ page }) => {
    await page.goto(`/pedir/${SLUG}`);
    await searchProducts(page, "MAIZ", "Buscar producto");
    await expect(page.getByRole("article")).toHaveCount(1);
    await expect(page.getByRole("article", { name: "Harina de maíz" })).toBeVisible();

    await page.goto(`/pedir/${SLUG}`);
    const drawer = await openCategories(page);
    await drawer.getByRole("link", { name: /^Limpieza/ }).click();
    await expect(page.getByRole("article")).toHaveCount(1);
    await expect(page.getByRole("article", { name: "Jabón de baño" })).toBeVisible();

    await page.goto(`/pedir/${SLUG}`);
    await (await openCategories(page)).getByRole("link", { name: "Solo disponibles" }).click();
    await expect(page.getByRole("article")).toHaveCount(2);
    await expect(page.getByRole("article", { name: "Aceite de girasol" })).toHaveCount(0);
  });

  test("la búsqueda filtra mientras se escribe, sin Enter, y el carrito es solo un icono", async ({
    page,
  }) => {
    await page.goto(`/pedir/${SLUG}`);
    await page.waitForLoadState("networkidle");
    const total = await page.getByRole("article").count();
    expect(total).toBeGreaterThan(1);
    await page.getByLabel("Buscar producto").pressSequentially("JAB", { delay: 40 });
    await expect(page).toHaveURL(/q=JAB/);
    await expect(page.getByRole("article")).toHaveCount(1);
    await expect(page.getByRole("article", { name: "Jabón de baño" })).toBeVisible();
    await page.getByRole("button", { name: "Borrar la búsqueda" }).click();
    await expect(page.getByRole("article")).toHaveCount(total);

    const cart = page.getByTestId("cart-link");
    await expect(cart).toHaveAccessibleName(/^Mi pedido, (vacío|\d+ productos?)$/);
    await expect(cart).not.toContainText("pedido");
    await expect(cart.locator("svg")).toBeVisible();
  });

  test("agrega productos, ve el total y el carrito se conserva al recargar", async ({ page }) => {
    await page.goto(`/pedir/${SLUG}`);
    await page.waitForLoadState("networkidle"); // hidratación terminada antes de escribir la cantidad
    await expect(page.getByTestId("cart-count")).toHaveText("0");
    await page.getByLabel("Cantidad de Harina de maíz").fill("3");
    await page.getByRole("button", { name: "Agregar Harina de maíz al pedido" }).click();
    await page.getByRole("button", { name: "Agregar Jabón de baño al pedido" }).click();
    await expect(page.getByTestId("cart-count")).toHaveText("2");
    await page.reload();
    await expect(page.getByTestId("cart-count")).toHaveText("2");

    await page.getByTestId("cart-link").click();
    await expect(page).toHaveURL(new RegExp(`/pedir/${SLUG}/pedido$`));
    await expect(page.getByTestId("line-usd-HAR-1")).toHaveText(/30,00/);
    await expect(page.getByTestId("total-usd")).toHaveText(/33,00/);
    await expect(page.getByTestId("total-bs")).toHaveText(/1\.320,00/);
    await expect(page.getByText("No pagas ahora")).toBeVisible();
  });

  test("datos inválidos marcan el campo y no crean nada", async ({ page }) => {
    await openOrderWith(page, [["Jabón de baño", 1]]);
    await page.getByLabel("Cédula o RIF").fill("abc");
    await page.getByLabel("Nombre", { exact: true }).fill("María");
    await page.getByLabel("Apellido").fill("Pérez");
    await page.getByLabel("Teléfono").fill("123");
    await page.getByRole("button", { name: "Hacer pedido" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "cédula o RIF válido" })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "teléfono válido" })).toBeVisible();
    await expect(page.getByLabel("Cédula o RIF")).toHaveAttribute("aria-invalid", "true");
    expect(orders()).toEqual([]);
  });

  test("una persona con una cédula nueva hace su pedido: va al cliente genérico con sus datos", async ({
    page,
  }) => {
    await openOrderWith(page, [
      ["Harina de maíz", 3],
      ["Jabón de baño", 1],
    ]);
    await page.getByLabel("Cédula o RIF").fill("V-12.345.678");
    await page.getByLabel("Nombre", { exact: true }).fill("María José");
    await page.getByLabel("Apellido").fill("Pérez");
    await page.getByLabel("Teléfono").fill("0412-1234567");
    await page.getByLabel(/Nota para la tienda/).fill("Paso a las 4");
    await page.getByRole("button", { name: "Hacer pedido" }).click();

    await expect(page.getByTestId("placed")).toBeVisible();
    await expect(page.getByTestId("placed-ref")).toHaveText(/^[0-9A-F]{8}$/);
    await expect(page.getByTestId("placed-total")).toContainText("33,00");
    await expect(page.getByText("Paga y retira tu pedido en Bodega E2E")).toBeVisible();

    expect(orders()).toEqual([
      `web_public|${GENERIC}|María José Pérez|+584121234567|V12345678|33.00`,
    ]);
    expect(
      one(
        `select notes from public.web_orders where org_id = (select id from public.organizations where slug = '${SLUG}')`,
      ),
    ).toBe(
      "Pedido web · María José Pérez · V12345678 · +584121234567 · Paga en la tienda · Nota: Paso a las 4",
    );

    // El carrito quedó vacío.
    await page.goto(`/pedir/${SLUG}`);
    await expect(page.getByTestId("cart-count")).toHaveText("0");
  });

  test("con la cédula de un cliente de Saint el pedido es suyo y la página no muestra nada de él", async ({
    page,
  }) => {
    await page.goto(`/pedir/${SLUG}`);
    await page.getByRole("button", { name: "Agregar Jabón de baño al pedido" }).click();
    await page.getByTestId("cart-link").click();
    await page.getByLabel("Cédula o RIF").fill("j305554441");
    await page.getByLabel("Nombre", { exact: true }).fill("Luis");
    await page.getByLabel("Apellido").fill("Gómez");
    await page.getByLabel("Teléfono").fill("+58 414 7654321");
    await page.getByRole("button", { name: "Hacer pedido" }).click();
    await expect(page.getByTestId("placed")).toBeVisible();

    const body = await page.locator("body").innerText();
    for (const secret of [SAINT_NAME, SAINT, "900", "crédito"]) expect(body).not.toContain(secret);
    expect(orders().at(-1)).toBe(`web_public|${SAINT}|Luis Gómez|+584147654321|J305554441|3.00`);
  });

  test("el campo trampa: un robot que lo llena recibe «pedido recibido» y no se crea nada", async ({
    page,
  }) => {
    const before = orders().length;
    await page.goto(`/pedir/${SLUG}`);
    await page.getByRole("button", { name: "Agregar Jabón de baño al pedido" }).click();
    await page.getByTestId("cart-link").click();
    await page.getByLabel("Cédula o RIF").fill("V-20111222");
    await page.getByLabel("Nombre", { exact: true }).fill("Robot");
    await page.getByLabel("Apellido").fill("Spam");
    await page.getByLabel("Teléfono").fill("0416-5550000");
    await page.locator("#f-website").fill("http://spam.example", { force: true });
    await page.getByRole("button", { name: "Hacer pedido" }).click();
    await expect(page.getByTestId("placed")).toBeVisible();
    expect(orders()).toHaveLength(before);
  });

  test("la tienda se maneja con el teclado: la persona llega al formulario y envía con Enter", async ({
    page,
  }) => {
    await page.goto(`/pedir/${SLUG}`);
    await page.getByLabel("Cantidad de Jabón de baño").focus();
    await page.keyboard.press("Tab"); // «Más unidades»
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "Agregar Jabón de baño al pedido" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("cart-count")).toHaveText("1");
  });

  test("una tienda que no existe, o que no activó pedidos públicos, muestra el aviso (404)", async ({
    page,
  }) => {
    for (const slug of ["no-existe-e2e", "demo-saint"]) {
      const response = await page.goto(`/pedir/${slug}`);
      expect(response?.status()).toBe(404);
      await expect(
        page.getByRole("heading", { name: "Esta tienda no recibe pedidos por la web" }),
      ).toBeVisible();
    }
  });

  test("sin sesión no redirige a /login y el catálogo de compradores sigue protegido", async ({
    page,
  }) => {
    await page.goto(`/pedir/${SLUG}`);
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto("/catalogo");
    await expect(page).toHaveURL(/\/login/);
  });
});
