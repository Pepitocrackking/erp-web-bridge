import { randomBytes } from "node:crypto";
import { devices, expect, test } from "@playwright/test";

// Gate 17 (parte automática) contra la web DESPLEGADA: un comprador NUEVO completa solicitud de
// acceso, aprobación, pedido y consulta de su historial, sin ayuda, en un teléfono emulado.
// Deja la organización de pruebas como estaba: borra al usuario, su solicitud, su pertenencia y el
// pedido (con la API de gestión de Supabase). La prueba en un teléfono REAL la hace el usuario
// (docs/evidence/phase-17.md).

const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`falta ${k} (ejecuta con run-with-secrets.mjs)`);
  return v;
};

/** Ejecuta SQL en la base de la nube con la API de gestión (el token no sale del entorno). */
async function sql<T = Record<string, unknown>>(query: string): Promise<T[]> {
  const ref = need("SUPABASE_PROJECT_REF");
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${need("SUPABASE_ACCESS_TOKEN")}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ query }),
  });
  if (!res.ok) throw new Error(`SQL falló (${res.status})`);
  return (await res.json()) as T[];
}

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

const stamp = Date.now().toString(36);
const NEW_EMAIL = `viaje-17-${stamp}@example.test`;
// Contraseña desechable del usuario de prueba, distinta en cada corrida (el usuario se borra al terminar).
const NEW_PASSWORD = `Viaje-${randomBytes(9).toString("hex")}`;
const NOTE = `17.9 recorrido ${stamp}`;

test.describe("recorrido de un comprador nuevo (teléfono emulado, nube)", () => {
  test.afterAll(async () => {
    await sql(
      `delete from public.web_orders where notes = ${quote(NOTE)};
       delete from public.customer_access_requests where user_id in (select id from auth.users where email = ${quote(NEW_EMAIL)});
       delete from public.org_members where user_id in (select id from auth.users where email = ${quote(NEW_EMAIL)});
       delete from auth.users where email = ${quote(NEW_EMAIL)};`,
    );
  });

  test("registro, solicitud, aprobación, pedido e historial", async ({
    page,
    browser,
    baseURL,
  }) => {
    const slug = need("ORG_SLUG");
    // El nuevo comprador se vincula al mismo cliente que el comprador de pruebas (tiene crédito).
    const [{ tax_id: taxId }] = await sql<{ tax_id: string }>(
      `select c.tax_id from public.org_members m
         join public.b2b_customers c on c.id = m.customer_id
         join auth.users u on u.id = m.user_id
        where u.email = ${quote(need("BUYER_EMAIL"))} limit 1`,
    );
    expect(taxId).toBeTruthy();

    // 1. El comprador crea su cuenta desde el enlace de la empresa.
    await page.goto(`/registro?empresa=${slug}`);
    await page.getByLabel("Correo").fill(NEW_EMAIL);
    await page.getByLabel(/^Contraseña/).fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Crear cuenta" }).click();
    await expect(page).toHaveURL(/\/acceso/);
    await expect(page.getByTestId("access-notice")).toContainText("todavía no tiene acceso");

    // 2. Pide acceso: un error del servidor no le borra lo escrito.
    await page.getByLabel("Código de la empresa").fill("empresa-que-no-existe");
    await page.getByLabel(/^RIF o cédula/).fill(taxId);
    await page.getByRole("button", { name: "Solicitar acceso" }).click();
    await expect(page.locator("form").getByRole("alert")).toContainText("No existe una empresa");
    await expect(page.getByLabel(/^RIF o cédula/)).toHaveValue(taxId);
    await page.getByLabel("Código de la empresa").fill(slug);
    await page.getByRole("button", { name: "Solicitar acceso" }).click();
    await expect(page.getByText("Pendiente de aprobación")).toBeVisible();
    await expect(page.getByTestId("access-notice")).toContainText("debe revisarla");

    // 3. El administrador (otra sesión) la aprueba desde el panel.
    const adminContext = await browser.newContext({
      ...devices["Pixel 7"],
      baseURL: baseURL!,
      locale: "es-VE",
    });
    try {
      const admin = await adminContext.newPage();
      await admin.goto("/login");
      await admin.getByLabel("Correo").fill(need("ADMIN_EMAIL"));
      await admin.getByLabel("Contraseña").fill(need("ADMIN_PASSWORD"));
      await admin.getByRole("button", { name: "Entrar", exact: true }).click();
      await expect(admin).toHaveURL(/\/catalogo$/);
      await admin.goto("/admin/solicitudes");
      const card = admin.getByRole("listitem", { name: NEW_EMAIL });
      await expect(card).toBeVisible();
      await card.getByRole("button", { name: /^Aprobar/ }).click();
      await expect(admin.getByRole("status")).toHaveText("Solicitud aprobada.");
    } finally {
      await adminContext.close();
    }

    // 4. El comprador ya entra al catálogo de la empresa y hace un pedido.
    await page.goto("/catalogo");
    await expect(page).toHaveURL(/\/catalogo$/);
    await page.getByRole("searchbox", { name: "Buscar productos" }).fill("SMOKE-001");
    await page.getByRole("button", { name: "Buscar" }).click();
    const name = "Producto de prueba (humo)";
    const qty = page.getByLabel(`Cantidad de ${name}`);
    await expect(async () => {
      await qty.fill("2");
      await expect(page.getByTestId("live-total-usd")).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 10_000 });
    await page.getByRole("button", { name: `Agregar ${name} al carrito` }).click();
    await expect(page.getByText(`Agregado al carrito: 2 × ${name}`).first()).toBeVisible();

    await page.getByRole("link", { name: /^Carrito/ }).click();
    await expect(page.getByRole("heading", { name: "Tu carrito" })).toBeVisible();
    await page.getByLabel(/^Notas para el proveedor/).fill(NOTE);
    const total = (await page.getByTestId("total-usd").innerText()).trim();
    await expect(page.getByRole("button", { name: "Confirmar pedido" })).toBeEnabled();
    await page.getByRole("button", { name: "Confirmar pedido" }).click();
    await expect(page.getByRole("heading", { name: "Pedido recibido" })).toBeVisible();

    // 5. Consulta su historial: el pedido está, con el mismo total y un estado en español.
    await page.getByRole("link", { name: "Ver mis pedidos" }).click();
    await expect(page).toHaveURL(/\/pedidos$/);
    const order = page.getByTestId("my-order").first();
    await expect(order.getByTestId("my-order-total-usd")).toHaveText(total);
    await expect(order.getByTestId("my-order-status")).toHaveText("Recibido");
    await page.screenshot({ path: "test-results-deployed/17-recorrido-pedidos.png" });

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
