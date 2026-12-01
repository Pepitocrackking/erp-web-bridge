import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { ANON_KEY, PASSWORD, SUPABASE_URL, login, psql } from "./helpers";

/**
 * Fase 18.5: panel de conversaciones del bot, de punta a punta contra el SIMULADOR de la Cloud API (scripts/whatsapp-sim.mjs).
 * El simulador emite mensajes ENTRANTES firmados hacia el webhook de la API y recibe lo que ella envía: nada sale a Meta.
 *
 * Crea y borra su propia organización (e2e-wapanel), su administrador y su comprador. Si ya hay una API corriendo en
 * el 3001 sin las variables del bot (WHATSAPP_APP_SECRET…), páralas: Playwright no la reinicia.
 */

const SIM = "http://127.0.0.1:3997";
const ORG_SLUG = "e2e-wapanel";
const ADMIN = "admin-wapanel@example.test";
const BUYER = "buyer-wapanel@example.test";
const SUFFIX = String(Math.floor(Math.random() * 9000) + 1000);
const BUYER_PHONE = `+58414100${SUFFIX}`;
const PHONE_NUMBER_ID = `9900${SUFFIX}00001`;

interface SimMessage {
  id: string;
  to: string;
  type?: string;
  text: string;
  template?: string;
}
const sent = async (phone: string): Promise<SimMessage[]> =>
  ((await (await fetch(`${SIM}/__messages`)).json()) as SimMessage[]).filter((m) => m.to === phone);
const say = async (body: Record<string, unknown>) => {
  const res = await fetch(`${SIM}/__inbound`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ phoneNumberId: PHONE_NUMBER_ID, from: BUYER_PHONE, ...body }),
  });
  return (await res.json()) as { webhookStatus: number };
};

/** Entra y espera a salir de /login (sin esto, el siguiente goto interrumpe el inicio de sesión). */
async function enter(page: Page, email: string) {
  await login(page, email);
  await expect(page).not.toHaveURL(/\/login/);
}

function cleanup() {
  psql(`delete from public.organizations where slug = '${ORG_SLUG}'`);
  psql(`delete from auth.users where email in ('${ADMIN}', '${BUYER}')`);
}

test.describe.serial("Fase 18.5: panel de conversaciones del bot (simulador)", () => {
  let orgId: string;

  async function signup(request: APIRequestContext, email: string) {
    const res = await request.post(`${SUPABASE_URL}/auth/v1/signup`, {
      headers: { apikey: ANON_KEY },
      data: { email, password: PASSWORD },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    return (body.user?.id ?? body.id) as string;
  }

  test.beforeAll(async ({ request }) => {
    cleanup();
    await fetch(`${SIM}/__reset`, { method: "POST" });
    const adminId = await signup(request, ADMIN);
    const buyerId = await signup(request, BUYER);
    orgId = psql(
      `insert into public.organizations (name, slug, erp_type, api_key_hash)
       values ('Tienda Panel', '${ORG_SLUG}', 'mock', encode(extensions.digest('erp_e2e_wapanel_key','sha256'),'hex'))
       returning id`,
    ).split("\n")[0]!;
    const customerId = psql(
      `insert into public.b2b_customers (org_id, erp_customer_code, tax_id, business_name, credit_limit_usd)
       values ('${orgId}', 'C-PANEL', 'J-1', 'Bodega Panel', 500) returning id`,
    ).split("\n")[0]!;
    psql(
      `insert into public.org_members (org_id, user_id, role) values ('${orgId}', '${adminId}', 'admin')`,
    );
    psql(
      `insert into public.org_members (org_id, user_id, role, customer_id) values ('${orgId}', '${buyerId}', 'customer', '${customerId}')`,
    );
    psql(
      `insert into public.notification_recipients (org_id, kind, user_id, customer_id, phone, consent_source)
       values ('${orgId}', 'customer', '${buyerId}', '${customerId}', '${BUYER_PHONE}', 'customer_web')`,
    );
    psql(
      `insert into public.whatsapp_numbers (phone_number_id, org_id) values ('${PHONE_NUMBER_ID}', '${orgId}')`,
    );
  });
  test.afterAll(() => cleanup());

  test("una firma inválida no entra al sistema", async () => {
    const r = await say({ text: "hola", badSignature: true });
    expect(r.webhookStatus).toBe(401);
    expect(psql(`select count(*) from public.whatsapp_inbound where org_id = '${orgId}'`)).toBe(
      "0",
    );
  });

  test("el cliente escribe, el bot contesta y la conversación aparece en el panel", async ({
    page,
  }) => {
    expect((await say({ text: "hola" })).webhookStatus).toBe(200);
    await expect
      .poll(async () => (await sent(BUYER_PHONE)).length, { timeout: 20_000 })
      .toBeGreaterThan(0);
    expect((await sent(BUYER_PHONE))[0]!.text).toContain("Bienvenido");

    await enter(page, ADMIN);
    await page.goto("/admin/conversaciones");
    const item = page.getByTestId("conv-item").filter({ hasText: "Bodega Panel" });
    await expect(item).toBeVisible();
    await expect(item).toHaveAttribute("data-mode", "bot");
    await item.click();
    await expect(page.getByTestId("conv-thread")).toHaveAttribute("data-mode", "bot");
    const messages = page.getByTestId("conv-message");
    await expect(messages.first()).toContainText("hola");
    await expect(messages.first()).toHaveAttribute("data-author", "customer");
    await expect(page.getByTestId("conv-messages")).toContainText("Bienvenido");
    // El bot no deja escribir a la persona hasta que tome el control.
    await expect(page.getByTestId("conv-text")).toHaveCount(0);
  });

  test("Fase 20.1: el panel muestra si Meta entregó, leyó o no pudo entregar cada mensaje", async ({
    page,
  }) => {
    const welcome = (await sent(BUYER_PHONE)).find((m) => m.text.includes("Bienvenido"))!;
    const emit = async (status: string, extra: Record<string, unknown> = {}) => {
      const res = await fetch(`${SIM}/__status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: welcome.id, status, phoneNumberId: PHONE_NUMBER_ID, ...extra }),
      });
      expect((await res.json()).webhookStatus).toBe(200);
    };
    const row = () =>
      page
        .getByTestId("conv-message")
        .filter({ hasText: "Bienvenido" })
        .getByTestId("conv-delivery");
    await enter(page, ADMIN);
    const open = async () => {
      await page.goto(`/admin/conversaciones?phone=${BUYER_PHONE.slice(1)}`);
    };

    await open();
    await expect(row()).toHaveAttribute("data-delivery", "sent");

    await emit("failed", { code: 131031, title: "Business Account locked" });
    await open();
    await expect(row()).toHaveAttribute("data-delivery", "failed");
    await expect(row()).toContainText("131031: Business Account locked");

    await emit("delivered");
    await open();
    await expect(row()).toHaveAttribute("data-delivery", "delivered");
    await expect(row()).not.toContainText("131031");

    await emit("read");
    await emit("delivered"); // llega tarde: no retrocede
    await open();
    await expect(row()).toHaveAttribute("data-delivery", "read");
  });

  test("tomar el control: el bot calla y el cliente recibe lo que escribe la persona", async ({
    page,
  }) => {
    await enter(page, ADMIN);
    await page.goto(`/admin/conversaciones?phone=${BUYER_PHONE.slice(1)}`);
    await page.getByTestId("conv-take").click();
    await expect(page.getByText("Tomaste el control")).toBeVisible();
    await expect(page.getByTestId("conv-thread")).toHaveAttribute("data-mode", "human");
    await expect(page.getByTestId("conv-item")).toHaveAttribute("data-mode", "human");

    // El cliente sigue escribiendo y el bot NO contesta (se espera más que el ciclo de la API).
    const before = (await sent(BUYER_PHONE)).length;
    await say({ text: "¿tienen aceite?" });
    await page.waitForTimeout(7000);
    expect((await sent(BUYER_PHONE)).length).toBe(before);
    await page.reload();
    await expect(page.getByTestId("conv-messages")).toContainText("¿tienen aceite?");

    await page.getByTestId("conv-text").fill("Sí, tenemos. ¿Cuántos necesitas?");
    await page.getByTestId("conv-send").click();
    await expect(page.getByText("Mensaje enviado.")).toBeVisible();
    await expect
      .poll(
        async () =>
          (await sent(BUYER_PHONE)).some((m) => m.text === "Sí, tenemos. ¿Cuántos necesitas?"),
        { timeout: 15_000 },
      )
      .toBe(true);
    await expect(page.getByTestId("conv-message").last()).toHaveAttribute("data-author", "staff");
  });

  test("con la ventana de 24 h cerrada solo sale la plantilla de reapertura y el panel lo avisa", async ({
    page,
  }) => {
    psql(
      `update public.whatsapp_conversations set last_inbound_at = now() - interval '30 hours' where org_id = '${orgId}' and phone = '${BUYER_PHONE}'`,
    );
    await fetch(`${SIM}/__window`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phone: BUYER_PHONE, hoursAgo: 30 }),
    });
    await enter(page, ADMIN);
    await page.goto(`/admin/conversaciones?phone=${BUYER_PHONE.slice(1)}`);
    await expect(page.getByText("Pasaron más de 24 h desde su último mensaje")).toBeVisible();
    await page.getByTestId("conv-text").fill("Te escribo de nuevo");
    await page.getByTestId("conv-send").click();
    await expect(page.getByText("tu texto no se entregó")).toBeVisible();
    await expect
      .poll(
        async () =>
          (await sent(BUYER_PHONE)).some((m) => m.template === "erp_bridge_reanudar_chat"),
        { timeout: 15_000 },
      )
      .toBe(true);
    expect((await sent(BUYER_PHONE)).some((m) => m.text === "Te escribo de nuevo")).toBe(false);
  });

  test("devolver al bot: vuelve a contestar desde el menú", async ({ page }) => {
    await enter(page, ADMIN);
    await page.goto(`/admin/conversaciones?phone=${BUYER_PHONE.slice(1)}`);
    await page.getByTestId("conv-release").click();
    await expect(page.getByText("Devuelto al bot")).toBeVisible();
    await expect(page.getByTestId("conv-thread")).toHaveAttribute("data-mode", "bot");

    const before = (await sent(BUYER_PHONE)).length;
    await say({ text: "hola otra vez" });
    // El bot vuelve al menú: una respuesta nueva con la pregunta de siempre («¿Qué … 👇»).
    await expect
      .poll(
        async () => (await sent(BUYER_PHONE)).slice(before).some((m) => /¿Qué .*👇/.test(m.text)),
        { timeout: 20_000 },
      )
      .toBe(true);
  });

  test("un comprador no ve el panel", async ({ page }) => {
    await enter(page, BUYER);
    await page.goto("/admin/conversaciones");
    await expect(page).toHaveURL(/\/catalogo/);
  });
});
