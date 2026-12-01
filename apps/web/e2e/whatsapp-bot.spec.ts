import { expect, test, type APIRequestContext } from "@playwright/test";
import { ANON_KEY, PASSWORD, SUPABASE_URL, psql } from "./helpers";

/**
 * Gate 18: el bot de pedidos por WhatsApp, de punta a punta contra el SIMULADOR de la Cloud API
 * (scripts/whatsapp-sim.mjs): el simulador emite los mensajes del cliente (firmados, como Meta) hacia el webhook de la
 * API y recibe lo que ella contesta. Nada sale a Meta.
 *
 * Comprueba que una conversación completa crea UN solo pedido con el precio y el crédito que decide la API (el cliente
 * solo toca opciones: nunca manda precios), que un mensaje duplicado o reprocesado no lo duplica, que sin crédito pasa
 * a una persona, que un número desconocido solo recibe la respuesta fija y que un consumidor final se registra por el
 * chat y paga en la tienda. Crea y borra sus propias organizaciones (e2e-wabot, e2e-wabot2).
 */

const SIM = "http://127.0.0.1:3997";
const SLUG_A = "e2e-wabot";
const SLUG_B = "e2e-wabot2";
const BUYER_OK = "buyer-wabot-ok@example.test";
const BUYER_POOR = "buyer-wabot-poor@example.test";
const SUFFIX = String(Math.floor(Math.random() * 9000) + 1000);
const PHONE_OK = `+58414200${SUFFIX}`;
const PHONE_POOR = `+58414300${SUFFIX}`;
const PHONE_STRANGER = `+58414400${SUFFIX}`;
const PHONE_CONSUMER = `+58414500${SUFFIX}`;
const PHONE_STAFF = `+58414600${SUFFIX}`;
const PN_A = `9910${SUFFIX}00001`;
const PN_B = `9920${SUFFIX}00001`;

interface SimMessage {
  to: string;
  text: string;
  template?: string;
  interactive?: {
    action?: {
      buttons?: Array<{ reply: { title: string } }>;
      sections?: Array<{ rows: Array<{ title: string; description?: string }> }>;
    };
  };
}

/** Lo que ve la persona en el chat: el texto y los títulos de los botones o de las filas de la lista. */
function visible(m: SimMessage): string {
  const a = m.interactive?.action;
  const titles = [
    ...(a?.buttons ?? []).map((b) => b.reply.title),
    ...(a?.sections ?? []).flatMap((sec) =>
      sec.rows.map((r) => `${r.title} ${r.description ?? ""}`),
    ),
  ];
  return [m.text, ...titles].join("\n");
}

const sentTo = async (phone: string): Promise<SimMessage[]> =>
  ((await (await fetch(`${SIM}/__messages`)).json()) as SimMessage[]).filter((m) => m.to === phone);

type Say = { text: string } | { button: string } | { list: string };

/** Emite lo que escribe o toca el cliente y espera a que el bot termine de contestar (nuevos mensajes y silencio). */
async function say(
  pn: string,
  from: string,
  what: Say,
  extra: Record<string, unknown> = {},
): Promise<{ replies: string[]; webhookBody: string; id: string }> {
  const before = (await sentTo(from)).length;
  const body: Record<string, unknown> = { phoneNumberId: pn, from, ...extra };
  if ("text" in what) body.text = what.text;
  else if ("button" in what) body.button = { id: what.button, title: what.button };
  else body.list = { id: what.list, title: what.list };
  const res = await fetch(`${SIM}/__inbound`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const out = (await res.json()) as { id: string; webhookStatus: number; webhookBody: string };
  expect(out.webhookStatus).toBe(200);
  let last = before;
  let quietSince = Date.now();
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 300));
    const n = (await sentTo(from)).length;
    if (n !== last) {
      last = n;
      quietSince = Date.now();
    } else if (n > before && Date.now() - quietSince > 1500) break;
  }
  const all = await sentTo(from);
  return {
    replies: all.slice(before).map(visible),
    webhookBody: out.webhookBody,
    id: out.id,
  };
}

const orderRows = (orgId: string) =>
  JSON.parse(
    psql(
      `select coalesce(json_agg(o), '[]') from (
         select customer_id, status, channel, pay_at_store, source_ref, contact_name, contact_phone, total_usd::float8 as total_usd, items
           from public.web_orders where org_id = '${orgId}' order by created_at) o`,
    ),
  ) as Array<Record<string, unknown>>;

function cleanup() {
  psql(`delete from public.organizations where slug in ('${SLUG_A}', '${SLUG_B}')`);
  psql(`delete from auth.users where email in ('${BUYER_OK}', '${BUYER_POOR}')`);
}

test.describe.serial("Gate 18: pedir por WhatsApp (simulador)", () => {
  test.setTimeout(150_000);
  let orgA: string;
  let orgB: string;

  async function signup(request: APIRequestContext, email: string) {
    const res = await request.post(`${SUPABASE_URL}/auth/v1/signup`, {
      headers: { apikey: ANON_KEY },
      data: { email, password: PASSWORD },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    return (body.user?.id ?? body.id) as string;
  }

  function makeOrg(slug: string, name: string, pn: string): string {
    const id = psql(
      `insert into public.organizations (name, slug, erp_type, api_key_hash, exchange_rate_bs)
       values ('${name}', '${slug}', 'mock', encode(extensions.digest('erp_${slug}_key','sha256'),'hex'), 40)
       returning id`,
    ).split("\n")[0]!;
    psql(`insert into public.whatsapp_numbers (phone_number_id, org_id) values ('${pn}', '${id}')`);
    psql(
      `insert into public.products (org_id, erp_sku, name, category, price_usd, stock, sync_hash)
       values ('${id}', 'ACE1', 'Aceite de girasol 1L', 'Aceites', 5, 50, 'h'),
              ('${id}', 'HAR1', 'Harina de maíz 1kg', 'Harinas', 1.5, 50, 'h')`,
    );
    return id;
  }

  async function buyer(
    request: APIRequestContext,
    org: string,
    email: string,
    phone: string,
    credit: number,
  ) {
    const userId = await signup(request, email);
    const customerId = psql(
      `insert into public.b2b_customers (org_id, erp_customer_code, tax_id, business_name, credit_limit_usd)
       values ('${org}', 'C-${phone.slice(-10)}', 'J-1', 'Bodega ${phone.slice(-10)}', ${credit}) returning id`,
    ).split("\n")[0]!;
    psql(
      `insert into public.org_members (org_id, user_id, role, customer_id) values ('${org}', '${userId}', 'customer', '${customerId}')`,
    );
    psql(
      `insert into public.notification_recipients (org_id, kind, user_id, customer_id, phone, consent_source)
       values ('${org}', 'customer', '${userId}', '${customerId}', '${phone}', 'customer_web')`,
    );
  }

  test.beforeAll(async ({ request }) => {
    cleanup();
    await fetch(`${SIM}/__reset`, { method: "POST" });
    orgA = makeOrg(SLUG_A, "Tienda Bot", PN_A);
    await buyer(request, orgA, BUYER_OK, PHONE_OK, 100);
    await buyer(request, orgA, BUYER_POOR, PHONE_POOR, 5);
    orgB = makeOrg(SLUG_B, "Tienda Abierta", PN_B);
    const generic = psql(
      `insert into public.b2b_customers (org_id, erp_customer_code, tax_id, business_name, credit_limit_usd)
       values ('${orgB}', 'CONSUMIDOR', 'V-0', 'Consumidor final', 0) returning id`,
    ).split("\n")[0]!;
    psql(
      `insert into public.whatsapp_settings (org_id, allow_consumers, consumer_customer_id) values ('${orgB}', true, '${generic}')`,
    );
  });
  test.afterAll(() => cleanup());

  test("una conversación completa crea UN pedido con el precio de la API; un duplicado o un reproceso no lo repiten", async () => {
    let r = await say(PN_A, PHONE_OK, { text: "hola" });
    expect(r.replies.join("\n")).toContain("Bienvenido");
    r = await say(PN_A, PHONE_OK, { button: "menu:order" });
    expect(r.replies.join("\n")).toContain("Aceites");
    r = await say(PN_A, PHONE_OK, { list: "cat:Aceites" });
    expect(r.replies.join("\n")).toContain("Aceite de girasol");
    await say(PN_A, PHONE_OK, { list: "sku:ACE1" });
    r = await say(PN_A, PHONE_OK, { button: "qty:3" });
    // El total lo calcula la API: 3 × $ 5,00 = $ 15,00 (el cliente solo tocó «3»).
    expect(r.replies.join("\n")).toContain("Total: $ 15,00");
    expect(orderRows(orgA)).toHaveLength(0);

    const confirm = await say(PN_A, PHONE_OK, { button: "cart:confirm" });
    expect(confirm.replies.join("\n")).toContain("¡Pedido recibido!");
    let rows = orderRows(orgA);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: "pending_sync",
      channel: "whatsapp",
      pay_at_store: false,
      total_usd: 15,
      contact_phone: PHONE_OK,
      items: [{ sku: "ACE1", quantity: 3, unit_price_usd: 5 }],
    });
    expect(rows[0]!.source_ref).toBe(`wa:${confirm.id}`);

    // Meta reintenta el mismo mensaje: el webhook lo reconoce y no pasa nada.
    const sentBefore = (await sentTo(PHONE_OK)).length;
    const dupRes = await fetch(`${SIM}/__inbound`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        phoneNumberId: PN_A,
        from: PHONE_OK,
        button: { id: "cart:confirm", title: "x" },
        id: confirm.id,
      }),
    });
    const dup = (await dupRes.json()) as { webhookStatus: number; webhookBody: string };
    expect(dup.webhookStatus).toBe(200);
    expect(JSON.parse(dup.webhookBody)).toMatchObject({ received: 0, duplicates: 1 });
    await new Promise((res) => setTimeout(res, 5000));
    expect((await sentTo(PHONE_OK)).length).toBe(sentBefore); // el duplicado no se contesta
    expect(orderRows(orgA)).toHaveLength(1);

    // Un reproceso del mensaje (la función murió a medias): vuelve a la cola y se contesta de nuevo sin duplicar el pedido.
    psql(
      `update public.whatsapp_inbound set status = 'pending' where wa_message_id = '${confirm.id}'`,
    );
    await expect
      .poll(
        () =>
          psql(`select status from public.whatsapp_inbound where wa_message_id = '${confirm.id}'`),
        { timeout: 20_000 },
      )
      .toMatch(/done|ignored/);
    rows = orderRows(orgA);
    expect(rows).toHaveLength(1);

    // La regla de oro: lo que el cliente mandó son ids de opciones y texto, jamás un precio.
    const payloads = psql(
      `select string_agg(payload::text, ' ') from public.whatsapp_inbound where org_id = '${orgA}'`,
    );
    expect(payloads).not.toMatch(/price|precio|usd|total/i);
  });

  test("sin crédito suficiente no se crea el pedido, la conversación pasa a una persona y la tienda recibe el aviso (20.2)", async () => {
    // Avisos activados y un miembro del personal con consentimiento: recibirá el aviso del traspaso.
    psql(
      `insert into public.notification_settings (org_id, enabled) values ('${orgA}', true)
       on conflict (org_id) do update set enabled = true`,
    );
    psql(
      `insert into public.notification_recipients (org_id, kind, label, phone, consent_source)
       values ('${orgA}', 'staff', 'Gerente', '${PHONE_STAFF}', 'admin')`,
    );
    await say(PN_A, PHONE_POOR, { text: "hola" });
    await say(PN_A, PHONE_POOR, { button: "menu:order" });
    await say(PN_A, PHONE_POOR, { list: "cat:Aceites" });
    await say(PN_A, PHONE_POOR, { list: "sku:ACE1" });
    await say(PN_A, PHONE_POOR, { button: "qty:3" });
    const r = await say(PN_A, PHONE_POOR, { button: "cart:confirm" });
    expect(r.replies.join("\n")).toContain("supera el crédito");
    const rows = orderRows(orgA).filter((o) => o.contact_phone === PHONE_POOR);
    expect(rows).toHaveLength(0);
    expect(
      psql(
        `select mode || '/' || handoff_reason from public.whatsapp_conversations where org_id = '${orgA}' and phone = '${PHONE_POOR}'`,
      ),
    ).toBe("human/credit");

    // El personal recibe la plantilla con el cliente y el motivo (el tick de avisos corre cada pocos segundos).
    await expect
      .poll(async () => (await sentTo(PHONE_STAFF)).length, { timeout: 30_000 })
      .toBeGreaterThan(0);
    const aviso = (await sentTo(PHONE_STAFF))[0]!;
    expect(aviso.template).toBe("erp_bridge_conversacion_asesor");
    expect(aviso.text).toContain("Bodega " + PHONE_POOR.slice(-10));
    expect(aviso.text).toContain("su pedido supera el crédito disponible");
    // Una sola vez, aunque el cliente siga escribiendo mientras lo atiende una persona.
    await say(PN_A, PHONE_POOR, { text: "¿hay alguien?" });
    expect((await sentTo(PHONE_STAFF)).length).toBe(1);
  });

  test("un número desconocido recibe solo la respuesta fija y no se crea nada ni se le avisa después", async () => {
    const r = await say(PN_A, PHONE_STRANGER, { text: "hola" });
    expect(r.replies).toHaveLength(1);
    expect(r.replies[0]).toContain("todavía no está registrado");
    expect(r.replies[0]).toContain("/registro");
    expect(psql(`select count(*) from public.whatsapp_consumers where org_id = '${orgA}'`)).toBe(
      "0",
    );
    expect(
      psql(
        `select count(*) from public.notification_recipients where org_id = '${orgA}' and phone = '${PHONE_STRANGER}'`,
      ),
    ).toBe("0");
    expect(
      psql(
        `select count(*) from public.notification_outbox where org_id = '${orgA}' and phone = '${PHONE_STRANGER}'`,
      ),
    ).toBe("0");
    // Nada más le llega, por mucho que esperemos (ningún aviso proactivo sin consentimiento).
    await new Promise((res) => setTimeout(res, 6000));
    expect(await sentTo(PHONE_STRANGER)).toHaveLength(1);
    expect(orderRows(orgA).filter((o) => o.contact_phone === PHONE_STRANGER)).toHaveLength(0);
  });

  test("un consumidor final se registra por el chat, pide sin crédito y paga en la tienda", async () => {
    let r = await say(PN_B, PHONE_CONSUMER, { text: "hola" });
    expect(r.replies.join("\n")).toContain("escríbeme tu nombre");
    r = await say(PN_B, PHONE_CONSUMER, { text: "Ana Pérez" });
    expect(r.replies.join("\n").toLowerCase()).toContain("pagas en la tienda");
    await say(PN_B, PHONE_CONSUMER, { button: "menu:order" });
    await say(PN_B, PHONE_CONSUMER, { list: "cat:Aceites" });
    await say(PN_B, PHONE_CONSUMER, { list: "sku:ACE1" });
    r = await say(PN_B, PHONE_CONSUMER, { button: "qty:3" });
    expect(r.replies.join("\n")).toContain("Total: $ 15,00");
    r = await say(PN_B, PHONE_CONSUMER, { button: "cart:confirm" });
    expect(r.replies.join("\n")).toContain("Pasa por la tienda");
    expect(r.replies.join("\n").toLowerCase()).not.toContain("crédito");

    const rows = orderRows(orgB);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      channel: "whatsapp",
      pay_at_store: true,
      contact_name: "Ana Pérez",
      contact_phone: PHONE_CONSUMER,
      total_usd: 15,
    });
    // Es un consumidor, no un comprador: no recibe avisos proactivos.
    expect(
      psql(
        `select count(*) from public.notification_recipients where org_id = '${orgB}' and phone = '${PHONE_CONSUMER}'`,
      ),
    ).toBe("0");
  });

  test("una firma inválida se rechaza y no deja rastro", async () => {
    const before = psql(`select count(*) from public.whatsapp_inbound where org_id = '${orgA}'`);
    const res = await fetch(`${SIM}/__inbound`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        phoneNumberId: PN_A,
        from: PHONE_OK,
        text: "hola",
        badSignature: true,
      }),
    });
    expect(((await res.json()) as { webhookStatus: number }).webhookStatus).toBe(401);
    expect(psql(`select count(*) from public.whatsapp_inbound where org_id = '${orgA}'`)).toBe(
      before,
    );
  });
});
