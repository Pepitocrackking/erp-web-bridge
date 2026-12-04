import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { ANON_KEY, API_URL, PASSWORD, SUPABASE_URL, login, psql, openAccountMenu } from "./helpers";

/**
 * Gate 14, de punta a punta contra el SIMULADOR de la Cloud API de WhatsApp (scripts/whatsapp-sim.mjs, puerto 3997;
 * Playwright lo levanta y apunta la API hacia él): ningún mensaje sale a Meta.
 *
 * Comprueba que cada evento genera su mensaje UNA sola vez, que sin consentimiento no se envía nada, que se
 * respetan las plantillas de la organización, los reintentos y el consentimiento retirado, y que el panel muestra
 * el registro. Crea y borra su propia organización (e2e-wa). Si ya hay una API corriendo en el 3001 sin las
 * variables de WhatsApp, páralas: Playwright no la reinicia.
 */

const SIM = "http://127.0.0.1:3997";
const ORG_SLUG = "e2e-wa";
const AGENT_KEY = "erp_e2e_wa_key";
const ADMIN = "admin-wa@example.test";
const BUYER = "buyer-wa@example.test";
const NEWBIE = "newbie-wa@example.test";
const TAX_ID = "J-98765432-1";
const SUFFIX = String(Math.floor(Math.random() * 9000) + 1000);
const STAFF_PHONE = `+58412000${SUFFIX}`;
const BUYER_PHONE = `+58414000${SUFFIX}`;
const NEWBIE_PHONE = `+58416000${SUFFIX}`;

interface SimMessage {
  id: string;
  to: string;
  template: string;
  params: string[];
  text: string;
}

const messages = async (): Promise<SimMessage[]> => (await fetch(`${SIM}/__messages`)).json();
const to = async (phone: string) => (await messages()).filter((m) => m.to === phone);
const resetSim = () => fetch(`${SIM}/__reset`, { method: "POST" });
const failNext = (body: Record<string, unknown>) =>
  fetch(`${SIM}/__fail`, { method: "POST", body: JSON.stringify(body) });
/** Deja pasar varias revisiones de la API (cada 2 s) para comprobar que NADA más sale. */
const settle = (page: Page) => page.waitForTimeout(7000);

function cleanup() {
  psql(`delete from public.organizations where slug = '${ORG_SLUG}'`);
  psql(`delete from auth.users where email in ('${ADMIN}', '${BUYER}', '${NEWBIE}')`);
}

test.describe.serial("Gate 14: avisos por WhatsApp (simulador)", () => {
  let org: string;
  let adminId: string;
  let buyerToken: string;
  let adminToken: string;

  async function signup(request: APIRequestContext, email: string) {
    const res = await request.post(`${SUPABASE_URL}/auth/v1/signup`, {
      headers: { apikey: ANON_KEY },
      data: { email, password: PASSWORD },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    return (body.user?.id ?? body.id) as string;
  }
  async function token(request: APIRequestContext, email: string) {
    const res = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      headers: { apikey: ANON_KEY },
      data: { email, password: PASSWORD },
    });
    return (await res.json()).access_token as string;
  }
  async function placeOrder(request: APIRequestContext): Promise<string> {
    const res = await request.post(`${API_URL}/v1/orgs/${org}/orders`, {
      headers: { authorization: `Bearer ${buyerToken}` },
      data: { items: [{ sku: "WA-1", quantity: 2 }] },
    });
    expect(res.status()).toBe(201);
    return (await res.json()).id as string;
  }
  /** Entra y espera a salir de /login: navegar antes de que la sesión quede puesta pierde la petición. */
  async function signIn(page: Page, email: string) {
    await login(page, email);
    await expect(page).not.toHaveURL(/\/login/);
  }
  const short = (id: string) => id.replace(/-/g, "").slice(0, 8).toUpperCase();
  const logRows = (page: Page) => page.getByTestId("wa-log-row");

  test.beforeAll(async ({ request }) => {
    const up = await fetch(`${SIM}/__health`)
      .then((r) => r.ok)
      .catch(() => false);
    test.skip(
      !up,
      "el simulador de WhatsApp no responde (lo levanta Playwright en el puerto 3997)",
    );
    cleanup();
    psql(
      `insert into public.organizations (name, slug, erp_type, api_key_hash)
       values ('Comercio WhatsApp', '${ORG_SLUG}', 'mock', encode(extensions.digest('${AGENT_KEY}', 'sha256'), 'hex'))`,
    );
    org = psql(`select id from public.organizations where slug = '${ORG_SLUG}'`);
    psql(
      `insert into public.products (org_id, erp_sku, name, price_usd, stock, sync_hash, is_active)
       values ('${org}', 'WA-1', 'Producto de prueba', 10, 1000, 'h', true)`,
    );
    psql(
      `insert into public.b2b_customers (org_id, erp_customer_code, tax_id, business_name, credit_limit_usd)
       values ('${org}', 'CWA1', '${TAX_ID}', 'Bodega WhatsApp', 100000)`,
    );
    adminId = await signup(request, ADMIN);
    const buyerId = await signup(request, BUYER);
    await signup(request, NEWBIE);
    const customerId = psql(`select id from public.b2b_customers where org_id = '${org}'`);
    psql(
      `insert into public.org_members (org_id, user_id, role) values ('${org}', '${adminId}', 'admin')`,
    );
    psql(
      `insert into public.org_members (org_id, user_id, role, customer_id) values ('${org}', '${buyerId}', 'customer', '${customerId}')`,
    );
    buyerToken = await token(request, BUYER);
    adminToken = await token(request, ADMIN);
    await resetSim();
  });

  test.afterAll(() => cleanup());

  test("el administrador activa los avisos y registra al personal (con sus validaciones)", async ({
    page,
  }) => {
    await signIn(page, ADMIN);
    await expect(page).toHaveURL(/\/catalogo$/);
    await page.goto("/admin/notificaciones");
    await expect(page.getByRole("heading", { name: "Avisos por WhatsApp" })).toBeVisible();
    // El proveedor (el simulador) está configurado y los avisos nacen apagados.
    await expect(page.getByTestId("wa-provider")).toHaveAttribute("data-configured", "true");
    await expect(page.getByTestId("wa-provider")).toContainText("127.0.0.1:3997");
    await expect(page.getByTestId("wa-enabled")).toHaveText("Apagados");

    // Un pedido con los avisos apagados no genera nada (comprobado más abajo, tras encenderlos).
    await page.getByLabel("Enviar avisos por WhatsApp").check();
    await page.getByRole("button", { name: "Guardar", exact: true }).first().click();
    await expect(page.getByRole("status")).toContainText("activados");
    await expect(page.getByTestId("wa-enabled")).toHaveText("Activados");

    // Validaciones del formulario del personal.
    const add = async (phone: string, consent: boolean) => {
      await page.getByLabel("Nombre", { exact: true }).fill("Gerente");
      await page.getByLabel("Teléfono (con código de país)").fill(phone);
      const box = page.getByLabel("Esta persona aceptó recibir avisos");
      if (consent) await box.check();
      else await box.uncheck();
      await page.getByRole("button", { name: "Agregar" }).click();
    };
    await add("0412 1234567", true);
    await expect(page.getByRole("alert").filter({ hasText: "Teléfono inválido" })).toBeVisible();
    await add(STAFF_PHONE, false);
    await expect(
      page.getByRole("alert").filter({ hasText: "aceptó recibir avisos" }),
    ).toBeVisible();
    await expect(page.getByTestId("wa-recipient")).toHaveCount(0);
    await add(
      `${STAFF_PHONE.slice(0, 3)} ${STAFF_PHONE.slice(3, 6)}-${STAFF_PHONE.slice(6)}`,
      true,
    );
    await expect(page.getByRole("status")).toContainText("Destinatario agregado");
    const row = page.locator('[data-testid="wa-recipient"][data-kind="staff"]');
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(STAFF_PHONE);
    await expect(row).toContainText("Con consentimiento");
    await add(STAFF_PHONE, true);
    await expect(page.getByRole("alert").filter({ hasText: "ya está registrado" })).toBeVisible();
  });

  test("un pedido sin consentimiento del comprador avisa solo al personal, una sola vez", async ({
    page,
    request,
  }) => {
    await resetSim();
    const order = await placeOrder(request);
    await expect.poll(async () => (await to(STAFF_PHONE)).length, { timeout: 20_000 }).toBe(1);
    const [m] = await to(STAFF_PHONE);
    expect(m!.template).toBe("erp_bridge_nuevo_pedido");
    expect(m!.params).toEqual(["Bodega WhatsApp", short(order), "$ 20,00"]);
    expect(m!.text).toBe(
      `Nuevo pedido recibido en la tienda. Número de pedido: ${short(order)}. Cliente: Bodega WhatsApp. Total del pedido: $ 20,00. Revisa el detalle en el panel de administración.`,
    );
    await settle(page);
    expect(await messages()).toHaveLength(1); // ni repite, ni escribe al comprador (no dio su consentimiento)

    await signIn(page, ADMIN);
    await page.goto("/admin/notificaciones");
    await expect(logRows(page)).toHaveCount(1);
    await expect(logRows(page).first()).toHaveAttribute("data-status", "sent");
    await expect(logRows(page).first()).toContainText("Personal · +58412***");
  });

  test("el comprador da su consentimiento en la web y recibe los avisos de sus pedidos", async ({
    page,
    request,
  }) => {
    await signIn(page, BUYER);
    await expect(page).toHaveURL(/\/catalogo$/);
    await openAccountMenu(page);
    await page.getByRole("link", { name: "Avisos por WhatsApp" }).click();
    await expect(page).toHaveURL(/\/cuenta\/notificaciones$/);
    // Sin marcar el consentimiento no se guarda nada.
    await page.getByLabel("Tu teléfono de WhatsApp (con código de país)").fill(BUYER_PHONE);
    await page.getByRole("button", { name: "Quiero recibir avisos" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "consentimiento" })).toBeVisible();
    await expect(page.getByTestId("my-wa-state")).toHaveCount(0);
    await page.getByLabel("Tu teléfono de WhatsApp (con código de país)").fill(BUYER_PHONE);
    await page.getByLabel(/Acepto que Comercio WhatsApp me escriba/).check();
    await page.getByRole("button", { name: "Quiero recibir avisos" }).click();
    await expect(page.getByTestId("my-wa-state")).toHaveAttribute("data-active", "true");
    await expect(page.getByTestId("my-wa-state")).toContainText(BUYER_PHONE);

    await resetSim();
    const order = await placeOrder(request);
    await expect.poll(async () => (await messages()).length, { timeout: 20_000 }).toBe(2);
    const mine = await to(BUYER_PHONE);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      template: "erp_bridge_pedido_recibido",
      params: [short(order), "$ 20,00"],
    });
    expect(await to(STAFF_PHONE)).toHaveLength(1);
    await settle(page);
    expect(await messages()).toHaveLength(2);
  });

  test("al llegar al ERP avisa al comprador; si el ERP lo rechaza, el personal recibe el motivo y el comprador un aviso sin detalles", async ({
    page,
    request,
  }) => {
    const order = await placeOrder(request);
    await expect.poll(async () => (await messages()).length, { timeout: 20_000 }).toBe(4); // 2 del test anterior + recibido x2
    await resetSim();
    psql(
      `update public.web_orders set status = 'synced_to_erp', erp_order_reference = 'PW0000042' where id = '${order}'`,
    );
    await expect.poll(async () => (await messages()).length, { timeout: 20_000 }).toBe(1);
    expect((await to(BUYER_PHONE))[0]).toMatchObject({
      template: "erp_bridge_pedido_en_erp",
      params: [short(order), "PW0000042"],
    });
    expect(await to(STAFF_PHONE)).toHaveLength(0);

    await resetSim();
    const second = await placeOrder(request);
    await expect.poll(async () => (await messages()).length, { timeout: 20_000 }).toBe(2);
    await resetSim();
    psql(
      `update public.web_orders set status = 'error', error_detail = E'SKU "X"\\ninexistente en el ERP' where id = '${second}'`,
    );
    await expect.poll(async () => (await messages()).length, { timeout: 20_000 }).toBe(2);
    expect((await to(STAFF_PHONE))[0]).toMatchObject({
      template: "erp_bridge_pedido_error",
      params: ["Bodega WhatsApp", short(second), 'SKU "X" inexistente en el ERP'],
    });
    const buyer = (await to(BUYER_PHONE))[0]!;
    expect(buyer).toMatchObject({
      template: "erp_bridge_pedido_rechazado",
      params: [short(second)],
    });
    expect(buyer.text).not.toContain("SKU");
    await settle(page);
    expect(await messages()).toHaveLength(2);
  });

  test("al retirar su consentimiento el comprador deja de recibir avisos, y el personal sigue recibiéndolos", async ({
    page,
    request,
  }) => {
    await signIn(page, BUYER);
    await page.goto("/cuenta/notificaciones");
    await page.getByRole("button", { name: "Dejar de recibir avisos" }).click();
    await expect(page.getByTestId("my-wa-state")).toHaveAttribute("data-active", "false");
    await resetSim();
    await placeOrder(request);
    await expect.poll(async () => (await to(STAFF_PHONE)).length, { timeout: 20_000 }).toBe(1);
    await settle(page);
    expect(await to(BUYER_PHONE)).toHaveLength(0);
    expect(await messages()).toHaveLength(1);
    // El registro de que lo dio y lo retiró se conserva; el administrador lo ve sin poder editarlo.
    expect(
      psql(
        `select count(*) from public.notification_recipients where org_id = '${org}' and kind = 'customer' and revoked_at is not null`,
      ),
    ).toBe("1");
  });

  test("el agente sin conexión avisa al personal una sola vez por caída", async ({ page }) => {
    await resetSim();
    psql(
      `update public.organizations set last_heartbeat_at = now() - interval '10 minutes' where id = '${org}'`,
    );
    await expect.poll(async () => (await to(STAFF_PHONE)).length, { timeout: 20_000 }).toBe(1);
    expect((await to(STAFF_PHONE))[0]).toMatchObject({
      template: "erp_bridge_agente_sin_conexion",
      params: ["Comercio WhatsApp", "10"],
    });
    await settle(page);
    expect(await to(STAFF_PHONE)).toHaveLength(1);
    // Vuelve el agente y se cae otra vez: un segundo aviso.
    psql(`update public.organizations set last_heartbeat_at = now() where id = '${org}'`);
    await page.waitForTimeout(5000);
    psql(
      `update public.organizations set last_heartbeat_at = now() - interval '15 minutes' where id = '${org}'`,
    );
    await expect.poll(async () => (await to(STAFF_PHONE)).length, { timeout: 20_000 }).toBe(2);
  });

  test("un fallo transitorio se reintenta; uno permanente queda en el registro y se reintenta desde el panel", async ({
    page,
    request,
  }) => {
    await resetSim();
    // Transitorio: 503 una vez; se acelera la espera (la real es de 30 s) y el segundo intento sale.
    await failNext({ times: 1, status: 503, code: 2, message: "Servicio no disponible" });
    const order = await placeOrder(request);
    await expect
      .poll(
        () =>
          psql(
            `select attempts || ':' || status from public.notification_outbox where org_id = '${org}' and params->>1 = '${short(order)}'`,
          ),
        { timeout: 20_000 },
      )
      .toBe("1:pending");
    psql(
      `update public.notification_outbox set next_attempt_at = now() where org_id = '${org}' and status = 'pending'`,
    );
    await expect.poll(async () => (await to(STAFF_PHONE)).length, { timeout: 20_000 }).toBe(1);
    expect(
      psql(
        `select attempts || ':' || status from public.notification_outbox where org_id = '${org}' and params->>1 = '${short(order)}'`,
      ),
    ).toBe("2:sent");

    // Permanente: la plantilla de la organización no existe en Meta. El simulador responde 132001.
    await signIn(page, ADMIN);
    await page.goto("/admin/notificaciones");
    const tpl = page.getByTestId("wa-template-order_received_staff");
    await tpl.getByLabel("Nombre en Meta").fill("plantilla_que_no_existe");
    await tpl.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Plantilla guardada");
    await resetSim();
    const order2 = await placeOrder(request);
    await expect
      .poll(
        () =>
          psql(
            `select status from public.notification_outbox where org_id = '${org}' and params->>1 = '${short(order2)}'`,
          ),
        { timeout: 20_000 },
      )
      .toBe("failed");
    await page.goto("/admin/notificaciones");
    const failed = page.locator('[data-testid="wa-log-row"][data-status="failed"]').first();
    await expect(failed).toContainText("132001");
    await expect(failed).toContainText("plantilla_que_no_existe");
    expect(await messages()).toHaveLength(0);

    // Se corrige la plantilla (restaurándola) y se reintenta desde el panel: sale, una sola vez.
    await tpl.getByRole("button", { name: "Restaurar" }).click();
    await expect(page.getByRole("status")).toContainText("Plantilla restaurada");
    // El reintento reenvía con el nombre que quedó guardado en el aviso (el viejo): sigue sin existir, así que se
    // comprueba el camino completo corrigiendo también el nombre del aviso fallido ANTES de reintentar. (Hacerlo
    // después dejaba un hueco: si el despachador lo tomaba entre el clic y la corrección, fallaba otra vez con 132001
    // y ya no estaba pendiente, así que nunca salía; bajo la carga de la suite completa ese hueco se notaba.)
    psql(
      `update public.notification_outbox set template_name = 'erp_bridge_nuevo_pedido' where org_id = '${org}' and status = 'failed'`,
    );
    await page
      .locator('[data-testid="wa-log-row"][data-status="failed"]')
      .first()
      .getByRole("button", { name: "Reintentar" })
      .click();
    await expect(page.getByRole("status")).toContainText("volvió a la cola");
    await expect.poll(async () => (await to(STAFF_PHONE)).length, { timeout: 20_000 }).toBe(1);
    await settle(page);
    expect(await to(STAFF_PHONE)).toHaveLength(1);
  });

  test("una plantilla apagada no envía", async ({ page, request }) => {
    await signIn(page, ADMIN);
    await page.goto("/admin/notificaciones");
    const tpl = page.getByTestId("wa-template-order_received_staff");
    await tpl.getByLabel("Activa").uncheck();
    await tpl.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Plantilla guardada");
    await resetSim();
    await placeOrder(request);
    await settle(page);
    expect(await messages()).toHaveLength(0);
    await page.goto("/admin/notificaciones");
    await tpl.getByLabel("Activa").check();
    await tpl.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page.getByRole("status")).toContainText("Plantilla guardada");
  });

  test("acceso aprobado: avisa a quien pidió el acceso con su consentimiento y deja registrado su teléfono", async ({
    page,
    request,
  }) => {
    await resetSim();
    await signIn(page, NEWBIE);
    await expect(page).toHaveURL(/\/acceso$/);
    await page.getByLabel("Código de la empresa").fill(ORG_SLUG);
    await page.getByLabel(/RIF o cédula/).fill(TAX_ID);
    // Teléfono sin consentimiento: no se guarda.
    await page.getByLabel("Tu teléfono (con código de país)").fill(NEWBIE_PHONE);
    await page.getByRole("button", { name: "Solicitar acceso" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "consentimiento" })).toBeVisible();
    // Tras un error React vacía el formulario: se vuelve a llenar, ahora con el consentimiento.
    await page.getByLabel("Código de la empresa").fill(ORG_SLUG);
    await page.getByLabel(/RIF o cédula/).fill(TAX_ID);
    await page.getByLabel("Tu teléfono (con código de país)").fill(NEWBIE_PHONE);
    await page.getByLabel(/Acepto que me escriban/).check();
    await page.getByRole("button", { name: "Solicitar acceso" }).click();
    await expect(page.getByText("Pendiente de aprobación")).toBeVisible();
    expect(await messages()).toHaveLength(0); // pedir acceso no avisa

    const requestId = psql(
      `select id from public.customer_access_requests where org_id = '${org}'`,
    );
    const res = await request.post(`${SUPABASE_URL}/rest/v1/rpc/approve_access_request`, {
      headers: { apikey: ANON_KEY, authorization: `Bearer ${adminToken}` },
      data: { p_request_id: requestId },
    });
    expect(res.status()).toBe(200);
    await expect.poll(async () => (await to(NEWBIE_PHONE)).length, { timeout: 20_000 }).toBe(1);
    expect((await to(NEWBIE_PHONE))[0]).toMatchObject({
      template: "erp_bridge_acceso_aprobado",
      params: ["Comercio WhatsApp"],
    });
    await settle(page);
    expect(await messages()).toHaveLength(1);
    expect(
      psql(
        `select consent_source from public.notification_recipients where org_id = '${org}' and phone = '${NEWBIE_PHONE}'`,
      ),
    ).toBe("access_request");

    // Ya es comprador del mismo cliente con consentimiento: recibe los avisos de los pedidos de su cliente.
    await resetSim();
    await placeOrder(request);
    await expect.poll(async () => (await to(NEWBIE_PHONE)).length, { timeout: 20_000 }).toBe(1);
  });

  test("el comprador solo ve su propia fila, y el administrador ve el registro con teléfonos parciales", async ({
    page,
  }) => {
    await signIn(page, ADMIN);
    await page.goto("/admin/notificaciones");
    await expect(page.locator('[data-testid="wa-recipient"][data-kind="customer"]')).toHaveCount(2);
    const text = await page.locator("main").innerText();
    expect(text).not.toContain(BUYER_PHONE); // los teléfonos de los compradores van enmascarados
    expect(text).toContain(`${BUYER_PHONE.slice(0, 6)}***${BUYER_PHONE.slice(-4)}`);
    // Los eventos no se ven por la API REST ni por un administrador.
    const events = await fetch(`${SUPABASE_URL}/rest/v1/notification_events?select=id`, {
      headers: { apikey: ANON_KEY, authorization: `Bearer ${adminToken}` },
    });
    expect(events.ok).toBe(false);
  });
});
