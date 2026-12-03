import { expect, test, type Page } from "@playwright/test";
import {
  ANON_KEY,
  API_URL,
  DEMO_ORG_ID,
  PASSWORD,
  SUPABASE_URL,
  USERS,
  loginAndOpenCatalog,
  psql,
} from "./helpers";

// Gate 10: precios por lista y por volumen, de punta a punta.
//
// Seed de demo-saint, producto P00001 (precio base 4,70):
//   L2 Mayorista (cliente C00001, usuario del seed): lista 4,23; desde 10 -> 4,02; desde 50 -> 3,81
//   L3 Distribuidor (cliente C00004, usuario creado aquí): lista 3,85; desde 10 -> 3,66; desde 50 -> 3,47

const SKU = "P00001";
const NAME = "Producto demo 1";
const BUYER_B = `pricing-b-${Date.now().toString(36)}@demo-saint.test`;
const NOTE = "Gate 10 (E2E de precios)";

async function search(page: Page, sku: string) {
  await page.getByRole("searchbox", { name: "Buscar productos" }).fill(sku);
  await page.getByRole("button", { name: "Buscar" }).click();
  await expect(page.getByRole("article", { name: NAME })).toBeVisible();
}

async function addToCart(page: Page, quantity: number) {
  // Esperar a que la página hidrate: `catalog-live` pasa a «live» desde un efecto del cliente. Si se escribe la cantidad antes,
  // React, al hidratar, devuelve el campo controlado a «1» entre el `fill` y el clic y se agrega 1 en vez de la cantidad pedida
  // (misma intermitencia que se corrigió en cart.spec.ts en la Fase 21).
  await expect(page.getByTestId("catalog-live")).toHaveAttribute("data-state", "live");
  const input = page.getByLabel(`Cantidad de ${NAME}`);
  await expect(async () => {
    await input.fill(String(quantity));
    await expect(input).toHaveValue(String(quantity), { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await page.getByRole("button", { name: `Agregar ${NAME} al carrito` }).click();
  await page.getByRole("link", { name: /^Carrito/ }).click();
  await expect(page.getByRole("heading", { name: "Tu carrito" })).toBeVisible();
}

async function tokenOf(
  request: import("@playwright/test").APIRequestContext,
  email: string,
): Promise<string> {
  const auth = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    headers: { apikey: ANON_KEY },
    data: { email, password: PASSWORD },
  });
  expect(auth.ok()).toBeTruthy();
  return (await auth.json()).access_token as string;
}

test.describe("precios por lista y por volumen (Gate 10)", () => {
  let buyerBId = "";
  let customerBId = "";

  test.beforeAll(async ({ request }) => {
    const res = await request.post(`${SUPABASE_URL}/auth/v1/signup`, {
      headers: { apikey: ANON_KEY },
      data: { email: BUYER_B, password: PASSWORD },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    buyerBId = (body.user?.id ?? body.id) as string;
    customerBId = psql(
      `select id from public.b2b_customers where org_id = '${DEMO_ORG_ID}' and erp_customer_code = 'C00004'`,
    );
    psql(
      `insert into public.org_members (org_id, user_id, role, customer_id) values ('${DEMO_ORG_ID}', '${buyerBId}', 'customer', '${customerBId}')`,
    );
  });

  test.afterAll(() => {
    psql(`delete from public.web_orders where org_id = '${DEMO_ORG_ID}' and notes = '${NOTE}'`);
    psql(`delete from public.org_members where user_id = '${buyerBId}'`);
    psql(`delete from auth.users where id = '${buyerBId}'`);
  });

  test("el mayorista ve su precio y sus tramos, y el carrito cobra el tramo de la cantidad", async ({
    page,
  }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await search(page, SKU);
    const card = page.getByRole("article", { name: NAME });
    await expect(card.getByTestId("price-usd")).toHaveText("$ 4,23");
    const tiers = card.getByTestId("tier-item");
    await expect(tiers).toHaveCount(2);
    await expect(tiers.nth(0)).toContainText("Desde 10 unidades: $ 4,02 c/u");
    await expect(tiers.nth(1)).toContainText("Desde 50 unidades: $ 3,81 c/u");

    await addToCart(page, 9);
    // 9 unidades no alcanzan el primer tramo: 9 x 4,23 = 38,07 y avisa cuánto falta.
    await expect(page.getByTestId(`line-usd-${SKU}`)).toHaveText("$ 38,07");
    await expect(page.getByTestId(`tier-applied-${SKU}`)).toHaveCount(0);
    await expect(page.getByTestId(`tier-next-${SKU}`)).toHaveText("Compra 1 más y paga $ 4,02 c/u");

    // 10 unidades: tramo -> 10 x 4,02 = 40,20 (el total sube aunque el unitario baje).
    const qty = page.getByLabel(`Cantidad de ${NAME}`);
    await qty.fill("10");
    await qty.blur();
    await expect(page.getByTestId(`line-usd-${SKU}`)).toHaveText("$ 40,20");
    await expect(page.getByTestId(`tier-applied-${SKU}`)).toContainText(
      "ahorras $ 0,21 por unidad",
    );
    await expect(page.getByTestId(`tier-next-${SKU}`)).toHaveText(
      "Compra 40 más y paga $ 3,81 c/u",
    );

    // 50 unidades: último tramo, ya no hay siguiente. 50 x 3,81 = 190,50.
    await qty.fill("50");
    await qty.blur();
    await expect(page.getByTestId(`line-usd-${SKU}`)).toHaveText("$ 190,50");
    await expect(page.getByTestId(`tier-next-${SKU}`)).toHaveCount(0);
  });

  test("otro comprador, con otra lista, ve y paga precios distintos por lo mismo", async ({
    browser,
    request,
  }) => {
    const ctx = await browser.newContext({ baseURL: "http://localhost:3100", locale: "es-VE" });
    const page = await ctx.newPage();
    try {
      await loginAndOpenCatalog(page, BUYER_B);
      await search(page, SKU);
      const card = page.getByRole("article", { name: NAME });
      await expect(card.getByTestId("price-usd")).toHaveText("$ 3,85"); // L3, no los 4,23 de L2
      await expect(card.getByTestId("tier-item").nth(0)).toContainText("Desde 10 unidades: $ 3,66");
      await addToCart(page, 10);
      await expect(page.getByTestId(`line-usd-${SKU}`)).toHaveText("$ 36,60"); // 10 x 3,66
    } finally {
      await ctx.close();
    }

    // Lo que paga de verdad lo fija la API: 10 x 3,66 = 36,60 (el mayorista pagaría 40,20).
    const token = await tokenOf(request, BUYER_B);
    const created = await request.post(`${API_URL}/v1/orgs/${DEMO_ORG_ID}/orders`, {
      headers: { authorization: `Bearer ${token}` },
      data: { items: [{ sku: SKU, quantity: 10 }], notes: NOTE },
    });
    expect(created.status()).toBe(201);
    const order = await created.json();
    expect(order.items).toEqual([{ sku: SKU, quantity: 10, unit_price_usd: 3.66 }]);
    expect(order.total_usd).toBe(36.6);
    expect(psql(`select items::text from public.web_orders where id = '${order.id}'`)).toContain(
      '"unit_price_usd": 3.66',
    );

    // Sin tramo (9 unidades) paga el precio de su lista: 9 x 3,85 = 34,65.
    const nine = await request.post(`${API_URL}/v1/orgs/${DEMO_ORG_ID}/orders`, {
      headers: { authorization: `Bearer ${token}` },
      data: { items: [{ sku: SKU, quantity: 9 }], notes: NOTE },
    });
    expect(nine.status()).toBe(201);
    expect((await nine.json()).total_usd).toBe(34.65);
  });

  test("la tarjeta cotiza en vivo al cambiar la cantidad y coincide con lo que cobra la API", async ({
    browser,
    request,
  }) => {
    // Comprador B (lista L3): 9 -> 3,85; 10 -> 3,66; 50 -> 3,47 (ver el seed arriba).
    const expected = [
      { qty: 1, unit: "$ 3,85", total: "$ 3,85", apiTotal: 3.85 },
      { qty: 9, unit: "$ 3,85", total: "$ 34,65", apiTotal: 34.65 },
      { qty: 10, unit: "$ 3,66", total: "$ 36,60", apiTotal: 36.6 },
      { qty: 49, unit: "$ 3,66", total: "$ 179,34", apiTotal: 179.34 },
      { qty: 50, unit: "$ 3,47", total: "$ 173,50", apiTotal: 173.5 },
    ];
    const ctx = await browser.newContext({ baseURL: "http://localhost:3100", locale: "es-VE" });
    const page = await ctx.newPage();
    try {
      await loginAndOpenCatalog(page, BUYER_B);
      await search(page, SKU);
      const card = page.getByRole("article", { name: NAME });
      const input = page.getByLabel(`Cantidad de ${NAME}`);
      for (const e of expected) {
        // `toPass`: el campo puede hidratarse después de la primera escritura.
        await expect(async () => {
          await input.fill(String(e.qty));
          await expect(card.getByTestId("live-total-usd")).toHaveText(e.total, { timeout: 500 });
        }).toPass({ timeout: 10_000 });
        await expect(card.getByTestId("live-unit")).toHaveText(e.unit);
        // El precio grande de la tarjeta no cambia: es el de una unidad.
        await expect(card.getByTestId("price-usd")).toHaveText("$ 3,85");
      }
      await expect(card.getByTestId("live-applied")).toContainText(
        "Con 50 unidades pagas $ 3,47 c/u: ahorras $ 19,00",
      );
      await expect(card.getByTestId("live-next")).toHaveCount(0);

      // Una cantidad inválida quita el total y deshabilita «Agregar», sin mensajes de error.
      await input.fill("");
      await expect(card.getByTestId("live-total-usd")).toHaveCount(0);
      await expect(page.getByRole("button", { name: `Agregar ${NAME} al carrito` })).toBeDisabled();
    } finally {
      await ctx.close();
    }

    // Lo que cotizó la tarjeta es lo que cobra la API al confirmar el pedido.
    const token = await tokenOf(request, BUYER_B);
    for (const e of expected) {
      const res = await request.post(`${API_URL}/v1/orgs/${DEMO_ORG_ID}/orders`, {
        headers: { authorization: `Bearer ${token}` },
        data: { items: [{ sku: SKU, quantity: e.qty }], notes: NOTE },
      });
      expect(res.status(), `cantidad ${e.qty}`).toBe(201);
      expect((await res.json()).total_usd, `cantidad ${e.qty}`).toBe(e.apiTotal);
    }
  });

  test("la API recalcula el precio y rechaza uno manipulado desde el cliente", async ({
    request,
  }) => {
    const token = await tokenOf(request, USERS.customer);
    const headers = { authorization: `Bearer ${token}`, apikey: ANON_KEY };
    const countOrders = () =>
      Number(
        psql(
          `select count(*) from public.web_orders where org_id = '${DEMO_ORG_ID}' and customer_id = (select id from public.b2b_customers where org_id = '${DEMO_ORG_ID}' and erp_customer_code = 'C00001')`,
        ),
      );
    const before = countOrders();
    for (const body of [
      { items: [{ sku: SKU, quantity: 10, unit_price_usd: 0.01 }] },
      { items: [{ sku: SKU, quantity: 10, price: 0.01 }] },
      { items: [{ sku: SKU, quantity: 10 }], total_usd: 0.01 },
      {
        items: [{ sku: SKU, quantity: 10 }],
        price_list_id: "c0000000-0000-4000-8000-000000000003",
      },
    ]) {
      const res = await request.post(`${API_URL}/v1/orgs/${DEMO_ORG_ID}/orders`, {
        headers,
        data: { ...body, notes: NOTE },
      });
      expect(res.status(), JSON.stringify(body)).toBe(400);
    }
    expect(countOrders()).toBe(before);
  });

  test("RLS: un comprador solo ve la lista y los tramos de la suya", async ({ request }) => {
    const token = await tokenOf(request, USERS.customer);
    const headers = { authorization: `Bearer ${token}`, apikey: ANON_KEY };
    const l2 = "c0000000-0000-4000-8000-000000000002";
    const l3 = "c0000000-0000-4000-8000-000000000003";

    const lists = await (
      await request.get(`${SUPABASE_URL}/rest/v1/price_lists?select=id,code`, { headers })
    ).json();
    expect(lists).toEqual([{ id: l2, code: "L2" }]);

    const tiers = await (
      await request.get(`${SUPABASE_URL}/rest/v1/product_price_tiers?select=price_list_id`, {
        headers,
      })
    ).json();
    expect(tiers.length).toBeGreaterThan(0);
    expect(new Set(tiers.map((t: { price_list_id: string }) => t.price_list_id))).toEqual(
      new Set([l2]),
    );

    // Pedir expresamente los tramos de otra lista de la misma organización: nada.
    const other = await (
      await request.get(
        `${SUPABASE_URL}/rest/v1/product_price_tiers?select=id&price_list_id=eq.${l3}`,
        { headers },
      )
    ).json();
    expect(other).toEqual([]);

    // Y no puede escribir tramos ni precios.
    const product = psql(
      `select id from public.products where org_id = '${DEMO_ORG_ID}' and erp_sku = '${SKU}'`,
    );
    const insert = await request.post(`${SUPABASE_URL}/rest/v1/product_price_tiers`, {
      headers: { ...headers, "content-type": "application/json" },
      data: {
        org_id: DEMO_ORG_ID,
        product_id: product,
        price_list_id: l2,
        min_quantity: 1,
        price_usd: 0.01,
      },
    });
    expect(insert.ok()).toBeFalsy();
    expect(
      psql(
        `select count(*) from public.product_price_tiers where product_id = '${product}' and min_quantity = 1`,
      ),
    ).toBe("0");
  });
});
