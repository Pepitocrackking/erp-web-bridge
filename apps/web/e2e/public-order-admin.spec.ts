import { randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { ANON_KEY, PASSWORD, SUPABASE_URL, login, psql } from "./helpers";

/**
 * Fase 22.4: el panel de la tienda para los pedidos sin cuenta. El vendedor pide a nombre de un cliente buscándolo por
 * cédula o RIF, el administrador activa los pedidos públicos (enlace y QR) y la lista de pedidos muestra el canal, el
 * nombre y la cédula PARCIAL de quien pidió. Crea y borra su propia tienda (e2e-pedir-adm) y sus usuarios.
 */
const SLUG = "e2e-pedir-adm";
const ADMIN = "admin-pedir@example.test";
const STAFF = "staff-pedir@example.test";
const BUYER = "buyer-pedir@example.test";
const SAINT = "C-SAINT-ADM";
const SAINT_NAME = "Distribuidora Ñandú E2E C.A.";

const one = (sql: string) => psql(sql).trim();
const ORG = `(select id from public.organizations where slug = '${SLUG}')`;

function cleanup() {
  psql(`delete from public.organizations where slug = '${SLUG}'`);
  psql(`delete from auth.users where email in ('${ADMIN}', '${STAFF}', '${BUYER}')`);
}

async function signup(request: APIRequestContext, email: string) {
  const res = await request.post(`${SUPABASE_URL}/auth/v1/signup`, {
    headers: { apikey: ANON_KEY },
    data: { email, password: PASSWORD },
  });
  expect(res.status()).toBe(200);
  const body = await res.json();
  return (body.user?.id ?? body.id) as string;
}

async function enter(page: Page, email: string) {
  await login(page, email);
  await expect(page).not.toHaveURL(/\/login/);
}

test.describe.serial("Fase 22.4: pedidos públicos y pedido del vendedor en el panel", () => {
  test.beforeAll(async ({ request }) => {
    cleanup();
    const adminId = await signup(request, ADMIN);
    const staffId = await signup(request, STAFF);
    const buyerId = await signup(request, BUYER);
    const key = randomBytes(16).toString("hex");
    psql(`insert into public.organizations (name, slug, erp_type, api_key_hash, exchange_rate_bs)
          values ('Tienda Panel Pedir', '${SLUG}', 'mock', encode(extensions.digest('${key}','sha256'),'hex'), 40)`);
    psql(
      `insert into public.price_lists (org_id, code, name) values (${ORG}, 'MAYOR', 'Mayorista')`,
    );
    psql(`insert into public.products (org_id, erp_sku, name, price_usd, stock, sync_hash) values
            (${ORG}, 'HAR-1', 'Harina de maíz', 10, 50, 'h'), (${ORG}, 'ACE-1', 'Aceite de girasol', 25, 9, 'h')`);
    psql(`insert into public.product_prices (org_id, product_id, price_list_id, price_usd)
          select ${ORG}, id, (select id from public.price_lists where org_id = ${ORG}), 8
            from public.products where org_id = ${ORG} and erp_sku = 'HAR-1'`);
    psql(`insert into public.b2b_customers (org_id, erp_customer_code, tax_id, business_name, credit_limit_usd, current_debt_usd, price_list_id) values
            (${ORG}, 'CF-ADM', 'J-000000000', 'CONSUMIDOR FINAL', 0, 0, null),
            (${ORG}, '${SAINT}', 'J-30.555.444-1', '${SAINT_NAME}', 100, 100, (select id from public.price_lists where org_id = ${ORG}))`);
    psql(
      `insert into public.org_members (org_id, user_id, role) values (${ORG}, '${adminId}', 'admin'), (${ORG}, '${staffId}', 'staff')`,
    );
    psql(`insert into public.org_members (org_id, user_id, role, customer_id)
          values (${ORG}, '${buyerId}', 'customer', (select id from public.b2b_customers where org_id = ${ORG} and erp_customer_code = '${SAINT}'))`);
  });
  test.afterAll(cleanup);

  test("sin activar, la página pública de la tienda no existe (404)", async ({ page }) => {
    expect((await page.goto(`/pedir/${SLUG}`))?.status()).toBe(404);
  });

  test("el administrador no puede activar sin elegir el cliente genérico", async ({ page }) => {
    await enter(page, ADMIN);
    await page.goto("/admin");
    await page.getByRole("link", { name: "Pedidos públicos" }).click();
    await expect(page).toHaveURL(/\/admin\/pedidos-publicos$/);
    await page.getByLabel("Recibir pedidos por la página pública").check();
    await page.getByRole("button", { name: "Guardar" }).click();
    await expect(page.getByTestId("settings-error")).toContainText("consumidor final");
    expect(one(`select count(*) from public.public_order_settings where org_id = ${ORG}`)).toBe(
      "0",
    );
  });

  test("lo activa con su cliente genérico y su WhatsApp: aparecen el enlace y el QR", async ({
    page,
  }) => {
    await enter(page, ADMIN);
    await page.goto("/admin/pedidos-publicos");
    await page.getByLabel("Recibir pedidos por la página pública").check();
    await page
      .getByLabel(/Cliente del ERP para quien no es cliente/)
      .selectOption({ label: "CONSUMIDOR FINAL (CF-ADM)" });
    await page.getByLabel(/WhatsApp de la tienda/).fill("0286-923 4567");
    await page.getByRole("button", { name: "Guardar" }).click();
    await expect(page.getByTestId("settings-ok")).toBeVisible();

    await expect(page.getByTestId("public-url")).toHaveText(new RegExp(`/pedir/${SLUG}$`));
    await expect(page.getByTestId("public-qr").locator("svg")).toBeVisible();
    await expect(page.getByRole("button", { name: "Copiar enlace" })).toBeVisible();
    expect(
      one(
        `select enabled || '|' || help_phone from public.public_order_settings where org_id = ${ORG}`,
      ),
    ).toBe("true|+582869234567");
    // Ya no es 404.
    expect((await page.goto(`/pedir/${SLUG}`))?.status()).toBe(200);
  });

  test("el vendedor pide a nombre de un cliente buscándolo por RIF: precio de SU lista, sin crédito", async ({
    page,
  }) => {
    await enter(page, STAFF);
    await page.goto("/admin");
    await page.getByRole("link", { name: "Pedir por un cliente" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Pedir por un cliente" }),
    ).toBeVisible();

    await page.getByLabel(/Cédula, RIF, nombre o código/).fill("j-30.555.444-1");
    await page.getByRole("button", { name: "Buscar" }).click();
    await page.getByRole("button", { name: new RegExp(SAINT_NAME) }).click();
    await expect(page.getByTestId("staff-customer")).toContainText(SAINT_NAME);

    await page.getByLabel("Buscar producto por nombre o código").fill("harina");
    await page.getByRole("button", { name: "Buscar" }).click();
    await page.getByRole("button", { name: "Agregar Harina de maíz" }).click();
    await page.getByLabel("Cantidad de Harina de maíz").fill("3");
    await page.getByLabel("Cantidad de Harina de maíz").blur();
    // 3 × $ 8 (lista mayorista del cliente), no $ 10; y aunque su crédito está agotado, se puede.
    await expect(page.getByTestId("staff-total")).toContainText("24,00");
    await expect(page.getByTestId("staff-total")).toContainText("960,00");
    await page.getByLabel(/Nota para la cajera/).fill("Lo retira el chofer");
    await page.getByRole("button", { name: "Crear pedido" }).click();

    await expect(page.getByTestId("staff-placed")).toBeVisible();
    await expect(page.getByTestId("staff-placed-ref")).toHaveText(/^[0-9A-F]{8}$/);
    expect(
      one(`select w.channel || '|' || c.erp_customer_code || '|' || (w.created_by is not null) || '|' || w.total_usd || '|' || w.notes
             from public.web_orders w join public.b2b_customers c on c.id = w.customer_id where w.org_id = ${ORG}`),
    ).toBe(`staff|${SAINT}|true|24.00|Pedido tomado por el vendedor · Lo retira el chofer`);
  });

  test("buscar un cliente que no existe sugiere la página pública", async ({ page }) => {
    await enter(page, STAFF);
    await page.goto("/admin/pedir");
    await page.getByLabel(/Cédula, RIF, nombre o código/).fill("V-11.111.111");
    await page.getByRole("button", { name: "Buscar" }).click();
    await expect(page.getByTestId("staff-no-customer")).toContainText("No hay un cliente con eso");
    await expect(page.getByRole("link", { name: "la página pública" })).toHaveAttribute(
      "href",
      `/pedir/${SLUG}`,
    );
  });

  test("la lista de pedidos muestra el canal, el nombre y la cédula parcial, nunca entera", async ({
    page,
    browser,
  }) => {
    // Un pedido público de una persona nueva.
    const visitor = await (await browser.newContext()).newPage();
    await visitor.goto(`/pedir/${SLUG}`);
    await visitor.getByRole("button", { name: "Agregar Aceite de girasol al pedido" }).click();
    await visitor.getByTestId("cart-link").click();
    await visitor.getByLabel("Cédula o RIF").fill("V-12.345.678");
    await visitor.getByLabel("Nombre", { exact: true }).fill("María");
    await visitor.getByLabel("Apellido").fill("Pérez");
    await visitor.getByLabel("Teléfono").fill("0412-1234567");
    await visitor.getByRole("button", { name: "Hacer pedido" }).click();
    await expect(visitor.getByTestId("placed")).toBeVisible();
    await visitor.close();

    await enter(page, ADMIN);
    await page.goto("/admin");
    const table = page.getByTestId("orders-table");
    await expect(table).toContainText("Pedido público");
    await expect(table).toContainText("María Pérez · V-••••5678 · +584121234567");
    await expect(table).toContainText("Tomado por el vendedor");
    expect(await table.innerText()).not.toContain("12345678");
    expect(await page.locator("body").innerHTML()).not.toContain("V12345678");
  });

  test("el vendedor (staff) no ve ni abre los ajustes de pedidos públicos", async ({ page }) => {
    await enter(page, STAFF);
    await page.goto("/admin");
    await expect(page.getByRole("link", { name: "Pedidos públicos" })).toHaveCount(0);
    await page.goto("/admin/pedidos-publicos");
    await expect(page).toHaveURL(/\/admin$/);
  });

  test("un comprador no puede pedir por otro: /admin/pedir lo manda al catálogo", async ({
    page,
  }) => {
    await enter(page, BUYER);
    await page.goto("/admin/pedir");
    await expect(page).toHaveURL(/\/catalogo$/);
  });
});
