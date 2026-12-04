import { expect, test, type APIRequestContext } from "@playwright/test";
import {
  ANON_KEY,
  API_URL,
  DEMO_ORG_ID,
  PASSWORD,
  SUPABASE_URL,
  USERS,
  login,
  loginAndOpenCatalog,
  psql,
  signOut,
  openAccountMenu,
} from "./helpers";

// 17.7: «Mis pedidos» del comprador y selector de empresa para quien pertenece a varias.

const MOCK_ORG_ID = "b0000000-0000-4000-8000-00000000000b";
const NOTE = "17.7 (E2E de Mis pedidos)";

async function tokenOf(request: APIRequestContext, email: string): Promise<string> {
  const auth = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    headers: { apikey: ANON_KEY },
    data: { email, password: PASSWORD },
  });
  expect(auth.ok()).toBeTruthy();
  return (await auth.json()).access_token as string;
}

test.describe("Mis pedidos", () => {
  let orderId = "";

  test.beforeAll(async ({ request }) => {
    // El mayorista (cliente C00001) hace un pedido real por la API: 10 × P00001 a $ 4,02 (tramo).
    const token = await tokenOf(request, USERS.customer);
    const created = await request.post(`${API_URL}/v1/orgs/${DEMO_ORG_ID}/orders`, {
      headers: { authorization: `Bearer ${token}` },
      data: { items: [{ sku: "P00001", quantity: 10 }], notes: NOTE },
    });
    expect(created.status()).toBe(201);
    orderId = (await created.json()).id as string;
  });

  test.afterAll(() => {
    psql(`delete from public.web_orders where org_id = '${DEMO_ORG_ID}' and notes = '${NOTE}'`);
  });

  test("el comprador ve su pedido con el total en USD y Bs, el estado y las líneas", async ({
    page,
  }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await openAccountMenu(page);
    await page.getByRole("link", { name: "Mis pedidos" }).click();
    await expect(page).toHaveURL(/\/pedidos$/);
    await expect(page.getByRole("heading", { name: "Mis pedidos" })).toBeVisible();

    const order = page.getByTestId("my-order").first(); // el más nuevo es el de esta prueba
    await expect(order.getByTestId("my-order-ref")).toHaveText(orderId.slice(0, 8));
    await expect(order.getByTestId("my-order-total-usd")).toHaveText("$ 40,20");
    await expect(order.getByTestId("my-order-total-bs")).toHaveText("(Bs. 1.467,30)");
    await expect(order.getByTestId("my-order-status")).toHaveText("Recibido");
    await expect(order).toContainText("Distribuidora Demo"); // el estado nombra a la empresa

    await order.getByText(/Ver el producto/).click();
    const line = order.getByRole("row", { name: /Producto demo 1/ });
    await expect(line).toContainText("P00001");
    await expect(line).toContainText("10");
    await expect(line).toContainText("$ 4,02");
    await expect(line).toContainText("$ 40,20");
  });

  test("el estado cambia con el pedido y un error no filtra detalles técnicos", async ({
    page,
  }) => {
    await loginAndOpenCatalog(page, USERS.customer);

    psql(
      `update public.web_orders set status = 'error', error_detail = 'ORA-00942 tabla SAPEDIDO inexistente' where id = '${orderId}'`,
    );
    await page.goto("/pedidos");
    const order = page.getByTestId("my-order").first();
    await expect(order.getByTestId("my-order-status")).toHaveText("Con problemas");
    await expect(order).toContainText("lo revisará desde su panel");
    await expect(page.locator("body")).not.toContainText("ORA-00942");
    await expect(page.locator("body")).not.toContainText("SAPEDIDO");

    psql(
      `update public.web_orders set status = 'approved', erp_order_reference = 'PW9999999', error_detail = null where id = '${orderId}'`,
    );
    await page.reload();
    await expect(order.getByTestId("my-order-status")).toHaveText("Aprobado");
    await expect(order.getByTestId("my-order-ref")).toHaveText("PW9999999");
  });

  test("solo ve los pedidos de su cliente, nunca los de otros", async ({ page }) => {
    const where = `org_id = '${DEMO_ORG_ID}' and customer_id`;
    const c00001 = `(select id from public.b2b_customers where org_id = '${DEMO_ORG_ID}' and erp_customer_code = 'C00001')`;
    const refs = (op: "=" | "<>") =>
      psql(
        `select coalesce(erp_order_reference, left(id::text, 8)) from public.web_orders where ${where} ${op} ${c00001}`,
      )
        .split("\n")
        .filter(Boolean);
    const mine = refs("=");
    const others = refs("<>");
    // La prueba solo vale si hay pedidos de otros clientes con los que contrastar.
    expect(others.length).toBeGreaterThan(0);
    expect(mine.length).toBeGreaterThan(0);

    await loginAndOpenCatalog(page, USERS.customer);
    await page.goto("/pedidos");
    const shown = await page.getByTestId("my-order-ref").allInnerTexts();
    expect(shown.length).toBe(Math.min(mine.length, 20));
    for (const ref of shown) expect(mine).toContain(ref);
    for (const ref of others) expect(shown).not.toContain(ref);
  });

  test("el personal no tiene «Mis pedidos»: va al panel; sin sesión, al login", async ({
    page,
  }) => {
    await page.goto("/pedidos");
    await expect(page).toHaveURL(/\/login$/);
    await login(page, USERS.admin);
    await expect(page).toHaveURL(/\/catalogo$/);
    await page.goto("/pedidos");
    await expect(page).toHaveURL(/\/admin$/);
  });

  test("tras pedir desde el carrito se ofrece ir al historial", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await page.goto("/carrito");
    await openAccountMenu(page);
    await expect(page.getByRole("link", { name: "Mis pedidos" })).toBeVisible();
  });
});

test.describe("selector de empresa", () => {
  test.beforeAll(() => {
    // El dueño de demo-saint también trabaja en demo-mock.
    psql(
      `insert into public.org_members (org_id, user_id, role) select '${MOCK_ORG_ID}', id, 'staff' from auth.users where email = '${USERS.admin}' on conflict do nothing`,
    );
  });

  test.afterAll(() => {
    psql(
      `delete from public.org_members where org_id = '${MOCK_ORG_ID}' and user_id = (select id from auth.users where email = '${USERS.admin}')`,
    );
  });

  test("quien pertenece a dos empresas puede cambiar y la elección persiste", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.admin);
    await expect(page.getByRole("heading", { name: "Distribuidora Demo" })).toBeVisible();

    await openAccountMenu(page); // el selector de empresa vive en el menú de la cuenta
    const select = page.getByLabel("Empresa");
    await expect(select.locator("option")).toHaveText(["Distribuidora Demo", "Comercial Beta"]);
    await select.selectOption({ label: "Comercial Beta" });
    await expect(page.getByRole("heading", { name: "Comercial Beta" })).toBeVisible();
    await expect(page).toHaveURL(/\/catalogo$/);

    // Persiste al recargar y se aplica al panel.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Comercial Beta" })).toBeVisible();
    await page.goto("/admin");
    await expect(page.getByText("Comercial Beta").first()).toBeVisible();
    // Como staff de demo-mock no es administrador: ve el panel pero no las pantallas de dueño.
    await expect(page.getByRole("link", { name: "Precios y listas" })).toHaveCount(0);

    // Al salir y volver a entrar se vuelve a la empresa más antigua.
    await signOut(page);
    await expect(page).toHaveURL(/\/login$/);
    await loginAndOpenCatalog(page, USERS.admin);
    await expect(page.getByRole("heading", { name: "Distribuidora Demo" })).toBeVisible();
  });

  test("con una sola empresa no hay selector", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await openAccountMenu(page);
    await expect(page.getByRole("link", { name: "Mis pedidos" })).toBeVisible(); // el menú sí está abierto
    await expect(page.getByLabel("Empresa")).toHaveCount(0);
  });

  test("una cookie de empresa ajena no se obedece", async ({ page, context }) => {
    // El comprador NO es miembro de demo-mock: forzar la cookie no le da acceso a esa empresa.
    await loginAndOpenCatalog(page, USERS.customer);
    await context.addCookies([
      { name: "erpwb_org", value: MOCK_ORG_ID, url: "http://localhost:3100" },
    ]);
    await page.goto("/catalogo");
    await expect(page.getByRole("heading", { name: "Distribuidora Demo" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Comercial Beta" })).toHaveCount(0);
  });
});
