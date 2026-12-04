import { expect, test } from "@playwright/test";
import { USERS, login, psql } from "./helpers";

/**
 * Fase 25: la portada `/` con las tiendas que aceptan pedidos sin cuenta. Crea y borra sus propias tiendas
 * (e2e-portada-*): ocho con pedidos públicos (así aparece el buscador) y una apagada.
 */
const PREFIX = "e2e-portada";
const NAMES = [
  "Ferretería Portada",
  "Bodega Portada",
  "Farmacia Portada",
  "Distribuidora Portada",
  "Minimarket Portada",
  "Librería Portada",
  "Panadería Portada",
  "Zapatería Portada",
];

function cleanup() {
  psql(`delete from public.organizations where slug like '${PREFIX}-%'`);
}

test.describe.serial("Fase 25: portada con las tiendas", () => {
  test.beforeAll(() => {
    cleanup();
    NAMES.forEach((name, i) => {
      const slug = `${PREFIX}-${i + 1}`;
      psql(`insert into public.organizations (name, slug, erp_type, api_key_hash)
            values ('${name}', '${slug}', 'mock', encode(extensions.digest('k${i}','sha256'),'hex'))`);
      const org = `(select id from public.organizations where slug = '${slug}')`;
      psql(`insert into public.b2b_customers (org_id, erp_customer_code, tax_id, business_name)
            values (${org}, 'CF', 'J-000000000', 'CONSUMIDOR FINAL')`);
      psql(`insert into public.public_order_settings (org_id, enabled, customer_id)
            values (${org}, true, (select id from public.b2b_customers where org_id = ${org} limit 1))`);
      if (i === 0) {
        psql(`insert into public.products (org_id, erp_sku, name, category, price_usd, stock, sync_hash) values
                (${org}, 'A1', 'Martillo', 'Herramientas', 8, 10, 'h'),
                (${org}, 'A2', 'Clavos', 'Herramientas', 2, 100, 'h')`);
      }
    });
    // Una tienda con la página pública apagada: no debe salir.
    psql(`insert into public.organizations (name, slug, erp_type, api_key_hash)
          values ('Tienda Apagada', '${PREFIX}-off', 'mock', encode(extensions.digest('off','sha256'),'hex'))`);
    const off = `(select id from public.organizations where slug = '${PREFIX}-off')`;
    psql(`insert into public.b2b_customers (org_id, erp_customer_code, tax_id, business_name)
          values (${off}, 'CF', 'J-000000000', 'CONSUMIDOR FINAL')`);
    psql(`insert into public.public_order_settings (org_id, enabled, customer_id)
          values (${off}, false, (select id from public.b2b_customers where org_id = ${off} limit 1))`);
  });
  test.afterAll(cleanup);

  test("sin iniciar sesión se ven las tiendas con pedidos públicos y no la apagada", async ({
    page,
  }) => {
    const response = await page.goto("/");
    expect(response?.status()).toBe(200);
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Pide en la tienda que quieras" }),
    ).toBeVisible();
    const cards = page.getByTestId("store-card");
    await expect(cards.filter({ hasText: "Ferretería Portada" })).toHaveCount(1);
    await expect(cards.filter({ hasText: "Zapatería Portada" })).toHaveCount(1);
    await expect(page.getByText("Tienda Apagada")).toHaveCount(0);
    await expect(cards.filter({ hasText: "Ferretería Portada" })).toContainText("2 productos");
    await expect(cards.filter({ hasText: "Bodega Portada" })).toContainText(
      "Sin productos todavía",
    );
  });

  test("«Iniciar sesión» está arriba a la derecha y lleva al login que ya existe", async ({
    page,
  }) => {
    await page.goto("/");
    const button = page.getByTestId("home-login");
    await expect(button).toBeVisible();
    const box = (await button.boundingBox())!;
    const width = page.viewportSize()!.width;
    expect(box.y, "arriba").toBeLessThan(80);
    expect(box.x + box.width, "a la derecha").toBeGreaterThan(width * 0.7);
    await button.click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByLabel("Correo")).toBeVisible();
    // Quien aún no tiene cuenta la crea desde el propio login.
    await expect(page.getByRole("link", { name: "Crear cuenta" })).toBeVisible();
  });

  test("un clic en una tienda lleva a sus productos, sin pedir cuenta, y se puede volver", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByTestId("store-card").filter({ hasText: "Ferretería Portada" }).click();
    await expect(page).toHaveURL(new RegExp(`/pedir/${PREFIX}-1$`));
    await expect(page.getByRole("heading", { level: 1, name: "Ferretería Portada" })).toBeVisible();
    await expect(page.getByRole("article", { name: "Martillo" })).toBeVisible();
    await expect(page.getByLabel("Correo")).toHaveCount(0);
    await page.getByTestId("all-stores").click();
    await expect(page).toHaveURL(/\/$/);
  });

  test("la tienda pública también tiene «Iniciar sesión» arriba a la derecha", async ({ page }) => {
    await page.goto(`/pedir/${PREFIX}-1`);
    const link = page.getByRole("link", { name: "Iniciar sesión" });
    await expect(link).toBeVisible();
    const box = (await link.boundingBox())!;
    expect(box.y).toBeLessThan(80);
    expect(box.x + box.width).toBeGreaterThan(page.viewportSize()!.width * 0.7);
    await link.click();
    await expect(page).toHaveURL(/\/login$/);
  });

  test("con ocho tiendas aparece el buscador y filtra mientras se escribe, sin Enter", async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForLoadState("networkidle"); // hidratado antes de escribir
    const box = page.getByRole("searchbox", { name: "Buscar tienda" });
    await expect(box).toBeVisible();
    await box.pressSequentially("libreria");
    await expect(page.getByTestId("store-card")).toHaveCount(1);
    await expect(page.getByTestId("store-card")).toContainText("Librería Portada");
    await box.fill("");
    await expect(page.getByTestId("store-card").first()).toBeVisible();
    expect(await page.getByTestId("store-card").count()).toBeGreaterThanOrEqual(NAMES.length);
  });

  test("los trazos verdes de la tarjeta se ven sin pasar el ratón y la portada ya no repite el login abajo", async ({
    page,
  }) => {
    await page.goto("/");
    const card = page.getByTestId("store-card").filter({ hasText: "Bodega Portada" });
    await expect(card).toBeVisible();
    await page.mouse.move(0, 0); // el ratón fuera de toda tarjeta
    await page.waitForTimeout(900);
    const accent = card.getByTestId("store-card-accent");
    const box = (await accent.boundingBox())!;
    const cardBox = (await card.boundingBox())!;
    expect(box.height, "franja de arriba visible").toBeGreaterThanOrEqual(4);
    expect(box.width).toBeGreaterThanOrEqual(cardBox.width - 2);
    const style = await card.evaluate((el) => {
      const s = getComputedStyle(el);
      return { ring: s.boxShadow };
    });
    expect(style.ring, "borde verde en reposo").not.toBe("none");
    const arrow = card.getByTestId("store-card-arrow");
    expect(await arrow.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
      "rgba(0, 0, 0, 0)",
    );
    // El «¿Eres cliente mayorista?» de abajo se quitó: «Iniciar sesión» solo está arriba.
    await expect(page.getByText("¿Eres cliente mayorista?")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Iniciar sesión" })).toHaveCount(1);
    await expect(page.getByRole("link", { name: "Crear cuenta" })).toHaveCount(0);
  });

  test("las tarjetas se mueven al pasar el ratón", async ({ page }) => {
    await page.goto("/");
    const card = page.getByTestId("store-card").filter({ hasText: "Bodega Portada" });
    await expect(card).toBeVisible();
    // Tailwind 4 mueve con la propiedad `translate`, no con `transform`.
    const transform = () => card.evaluate((el) => getComputedStyle(el).translate);
    await page.waitForTimeout(900); // termina la aparición en cascada
    const before = await transform();
    await card.hover();
    await expect.poll(transform, { timeout: 3000 }).not.toBe(before);
    expect(await transform()).toMatch(/-\d+(\.\d+)?px/);
  });

  test("quien prefiere menos movimiento no ve que la tarjeta se desplace", async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    const page = await context.newPage();
    await page.goto("/");
    const card = page.getByTestId("store-card").first();
    await card.hover();
    await page.waitForTimeout(400);
    expect(await card.evaluate((el) => getComputedStyle(el).translate)).not.toMatch(/-\d/);
    await context.close();
  });

  test("con teclado: Tab llega a una tarjeta, se ve el foco y Enter abre la tienda", async ({
    page,
  }) => {
    await page.goto("/");
    const card = page.getByTestId("store-card").filter({ hasText: "Ferretería Portada" });
    await card.focus();
    const outline = await card.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).not.toBe("none");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/pedir/${PREFIX}-1$`));
  });

  test("con sesión iniciada la portada ofrece «Mi catálogo» en vez de «Iniciar sesión»", async ({
    page,
  }) => {
    await login(page, USERS.customer);
    await expect(page).toHaveURL(/\/catalogo$/);
    await page.goto("/");
    await expect(page.getByTestId("home-account")).toHaveText("Mi catálogo");
    await expect(page.getByTestId("home-login")).toHaveCount(0);
    await page.getByTestId("home-account").click();
    await expect(page).toHaveURL(/\/catalogo$/);
  });

  test.describe("pantalla de teléfono (360 px)", () => {
    test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

    test("la portada y la tienda caben, y «Iniciar sesión» se alcanza en ambas", async ({
      page,
    }) => {
      for (const path of ["/", `/pedir/${PREFIX}-1`]) {
        await page.goto(path);
        await expect(page.getByRole("link", { name: "Iniciar sesión" }).first()).toBeInViewport({
          ratio: 1,
        });
        const { scroll, inner } = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          inner: window.innerWidth,
        }));
        expect(scroll, `${path}: scrollWidth ${scroll} > ${inner}`).toBeLessThanOrEqual(inner);
      }
    });
  });
});
