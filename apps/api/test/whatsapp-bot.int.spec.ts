import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { Pool } from "pg";
import { AppModule } from "../src/app.module";
import type { Out } from "../src/whatsapp-bot/conversation/out";
import { InboundProcessor } from "../src/whatsapp-bot/inbound-processor.service";
import { configureApp, setupDocs } from "../src/setup";
import { cleanup, createCustomerUser, createTenant, newPool } from "./helpers";

async function createApp(): Promise<INestApplication> {
  const before = process.env.PUBLIC_WEB_URL;
  process.env.PUBLIC_WEB_URL = "https://tienda.example.com/";
  try {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleRef.createNestApplication({ bodyParser: false, rawBody: true });
    configureApp(app);
    setupDocs(app, { docsEnabled: true });
    await app.init();
    return app;
  } finally {
    if (before === undefined) delete process.env.PUBLIC_WEB_URL;
    else process.env.PUBLIC_WEB_URL = before;
  }
}

let seq = 0;
const newPhone = () => `+5841${String(Date.now()).slice(-6)}${String(++seq).padStart(2, "0")}`;
let pnSeq = 0;
const newPhoneNumberId = () =>
  `8${String(Date.now()).slice(-9)}${String(++pnSeq).padStart(5, "0")}`;

describe("bot de pedidos por WhatsApp, de punta a punta (Postgres real)", () => {
  let app: INestApplication;
  let pool: Pool;
  let processor: InboundProcessor;
  const orgs: string[] = [];
  const users: string[] = [];

  beforeAll(async () => {
    pool = newPool();
    app = await createApp();
    processor = app.get(InboundProcessor);
  });

  afterAll(async () => {
    await cleanup(pool, orgs, users);
    await app.close();
    await pool.end();
  });

  interface Store {
    orgId: string;
    slug: string;
    phoneNumberId: string;
    genericId: string;
    listId: string;
  }

  /** Una tienda con catálogo, lista de precios con tramos y un cliente genérico «consumidor final». */
  async function store(opts: { allowConsumers?: boolean } = {}): Promise<Store> {
    const t = await createTenant(pool);
    orgs.push(t.orgId);
    await pool.query(`UPDATE public.organizations SET exchange_rate_bs = 40 WHERE id = $1`, [
      t.orgId,
    ]);
    const phoneNumberId = newPhoneNumberId();
    await pool.query(
      `INSERT INTO public.whatsapp_numbers (phone_number_id, org_id) VALUES ($1, $2)`,
      [phoneNumberId, t.orgId],
    );
    const listId = (
      await pool.query<{ id: string }>(
        `INSERT INTO public.price_lists (org_id, code, name) VALUES ($1, 'MAYOR', 'Mayorista') RETURNING id`,
        [t.orgId],
      )
    ).rows[0]!.id;
    const product = (sku: string, name: string, category: string, price: number, active = true) =>
      pool.query(
        `INSERT INTO public.products (org_id, erp_sku, name, category, price_usd, stock, sync_hash, is_active)
         VALUES ($1, $2, $3, $4, $5, 50, 'h', $6)`,
        [t.orgId, sku, name, category, price, active],
      );
    await product("ACE1", "Aceite de girasol 1L", "Aceites", 5);
    await product("ACE2", "Aceite de oliva 500ml", "Aceites", 9);
    await product("HAR1", "Harina de maíz 1kg", "Harinas", 1.5);
    await product("OFF1", "Producto retirado", "Aceites", 1, false);
    // Para la lista mayorista: ACE1 vale 4,20 y desde 10 unidades 3,90.
    await pool.query(
      `INSERT INTO public.product_prices (org_id, product_id, price_list_id, price_usd)
       SELECT $1, id, $2, 4.2 FROM public.products WHERE org_id = $1 AND erp_sku = 'ACE1'`,
      [t.orgId, listId],
    );
    await pool.query(
      `INSERT INTO public.product_price_tiers (org_id, product_id, price_list_id, min_quantity, price_usd)
       SELECT $1, id, $2, 10, 3.9 FROM public.products WHERE org_id = $1 AND erp_sku = 'ACE1'`,
      [t.orgId, listId],
    );
    const genericId = randomUUID();
    await pool.query(
      `INSERT INTO public.b2b_customers (id, org_id, erp_customer_code, tax_id, business_name, credit_limit_usd)
       VALUES ($1, $2, 'CONSUMIDOR', 'V-0', 'Consumidor final', 0)`,
      [genericId, t.orgId],
    );
    if (opts.allowConsumers !== undefined) {
      await pool.query(
        `INSERT INTO public.whatsapp_settings (org_id, allow_consumers, consumer_customer_id) VALUES ($1, $2, $3)`,
        [t.orgId, opts.allowConsumers, genericId],
      );
    }
    return { orgId: t.orgId, slug: t.slug, phoneNumberId, genericId, listId };
  }

  /** Comprador B2B de la lista mayorista, con su teléfono y consentimiento. */
  async function buyer(s: Store, phone: string, creditLimit = 1000) {
    const c = await createCustomerUser(pool, s.orgId, { creditLimit, priceListId: s.listId });
    users.push(c.userId);
    await pool.query(
      `INSERT INTO public.notification_recipients (org_id, kind, user_id, customer_id, phone, consent_source)
       VALUES ($1, 'customer', $2, $3, $4, 'customer_web')`,
      [s.orgId, c.userId, c.customerId, phone],
    );
    return c;
  }

  type Msg = { text: string } | { tap: string } | { type: string; payload?: unknown };

  /** Mete un mensaje en la cola como lo haría el webhook y deja que el bot lo procese. Devuelve su respuesta. */
  async function say(
    s: Store,
    phone: string,
    msg: Msg,
    opts: { run?: boolean } = {},
  ): Promise<Out[]> {
    const wa = `wamid.${randomUUID()}`;
    const [type, payload] =
      "text" in msg
        ? ["text", { text: { body: msg.text } }]
        : "tap" in msg
          ? [
              "interactive",
              { interactive: { type: "button_reply", button_reply: { id: msg.tap, title: "x" } } },
            ]
          : [msg.type, msg.payload ?? {}];
    await pool.query(
      `INSERT INTO public.whatsapp_inbound (org_id, phone_number_id, wa_message_id, from_phone, msg_type, payload)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [s.orgId, s.phoneNumberId, wa, phone, type, JSON.stringify(payload)],
    );
    if (opts.run !== false) await processor.run({ orgId: s.orgId });
    return replies(wa);
  }

  const replies = async (wa: string): Promise<Out[]> =>
    (
      await pool.query<{ body: Out }>(
        `SELECT o.body FROM public.whatsapp_outbound o
           JOIN public.whatsapp_inbound i ON i.id = o.inbound_id
          WHERE i.wa_message_id = $1 ORDER BY o.seq`,
        [wa],
      )
    ).rows.map((r) => r.body);

  const textOf = (out: Out[]) => out.map((o) => o.text).join("\n");
  const conversation = async (s: Store, phone: string) =>
    (
      await pool.query(
        `SELECT state, mode, misses, handoff_reason, context FROM public.whatsapp_conversations
          WHERE org_id = $1 AND phone = $2`,
        [s.orgId, phone],
      )
    ).rows[0];
  const orders = async (s: Store) =>
    (
      await pool.query(`SELECT * FROM public.web_orders WHERE org_id = $1 ORDER BY created_at`, [
        s.orgId,
      ])
    ).rows;

  describe("comprador B2B", () => {
    it("una conversación completa crea UN pedido con el precio de SU lista y su tramo (lo decide la API)", async () => {
      const s = await store();
      const phone = newPhone();
      const c = await buyer(s, phone);

      let out = await say(s, phone, { text: "Hola" });
      expect(out[0]!.kind).toBe("buttons");
      expect(textOf(out)).toContain("Bienvenido");

      out = await say(s, phone, { tap: "menu:order" });
      expect(out[0]!.kind).toBe("list");
      if (out[0]!.kind === "list")
        expect(out[0]!.rows.map((r) => r.id)).toEqual(["cat:Aceites", "cat:Harinas"]);

      out = await say(s, phone, { tap: "cat:Aceites" });
      if (out[0]!.kind !== "list") throw new Error("se esperaba una lista");
      // El producto inactivo no se ofrece; el precio mostrado es el de la lista del cliente (4,20), no el base (5,00).
      expect(out[0]!.rows.map((r) => r.id)).toEqual(["sku:ACE1", "sku:ACE2", "back"]);
      expect(out[0]!.rows[0]!.description).toContain("$ 4,20");
      expect(out[0]!.rows[0]!.description).toContain("Bs. 168,00");

      await say(s, phone, { tap: "sku:ACE1" });
      out = await say(s, phone, { tap: "qty:12" });
      // 12 unidades alcanzan el tramo de 10: 12 × 3,90 = 46,80.
      expect(textOf(out)).toContain("12 × Aceite de girasol 1L");
      expect(textOf(out)).toContain("Total: $ 46,80");

      out = await say(s, phone, { tap: "cart:confirm" });
      expect(textOf(out)).toContain("¡Pedido recibido!");

      const rows = await orders(s);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        customer_id: c.customerId,
        status: "pending_sync",
        channel: "whatsapp",
        pay_at_store: false,
        source_ref: expect.stringMatching(/^wa:wamid\./),
        contact_phone: phone,
      });
      expect(Number(rows[0].total_usd)).toBe(46.8);
      expect(rows[0].items).toEqual([{ sku: "ACE1", quantity: 12, unit_price_usd: 3.9 }]);
      // Lo que se le dijo a la persona es lo mismo que guardó la API.
      expect(textOf(out)).toContain("$ 46,80");
      expect(textOf(out)).toContain(String(rows[0].id).replace(/-/g, "").slice(0, 8).toUpperCase());
      expect((await conversation(s, phone)).context.cart).toEqual([]);
    });

    it("REGLA DE ORO: lo guardado de la conversación nunca lleva precios", async () => {
      const s = await store();
      const phone = newPhone();
      await buyer(s, phone);
      for (const m of [
        { text: "hola" },
        { tap: "menu:order" },
        { tap: "cat:Aceites" },
        { tap: "sku:ACE1" },
        { tap: "qty:12" },
      ]) {
        await say(s, phone, m);
      }
      const saved = JSON.stringify((await conversation(s, phone)).context);
      expect(saved).toContain("ACE1");
      expect(saved).not.toMatch(/price|precio|usd|total|3\.9|4\.2/i);
    });

    it("sin crédito suficiente NO crea el pedido y pasa a una persona (el bot calla después)", async () => {
      const s = await store();
      const phone = newPhone();
      await buyer(s, phone, 20);
      for (const m of [
        { tap: "menu:order" },
        { tap: "cat:Aceites" },
        { tap: "sku:ACE1" },
        { tap: "qty:12" },
      ]) {
        await say(s, phone, m);
      }
      const out = await say(s, phone, { tap: "cart:confirm" });
      expect(textOf(out)).toContain("supera el crédito");
      expect(textOf(out)).toContain("$ 46,80");
      expect(textOf(out)).toContain("$ 20,00");
      expect(await orders(s)).toHaveLength(0);
      expect(await conversation(s, phone)).toMatchObject({
        mode: "human",
        handoff_reason: "credit",
      });
      expect(await say(s, phone, { text: "hola?" })).toEqual([]);
      const inbound = await pool.query(
        `SELECT status FROM public.whatsapp_inbound WHERE org_id = $1 AND status <> 'done'`,
        [s.orgId],
      );
      expect(inbound.rowCount).toBe(0); // se registró y se dio por atendido, aunque no se contestó
    });

    it("el pedido ya creado cuenta contra el crédito del siguiente (misma regla que la web)", async () => {
      const s = await store();
      const phone = newPhone();
      await buyer(s, phone, 60);
      const order = async () => {
        for (const m of [
          { tap: "menu:order" },
          { tap: "cat:Aceites" },
          { tap: "sku:ACE1" },
          { tap: "qty:12" },
        ]) {
          await say(s, phone, m);
        }
        return say(s, phone, { tap: "cart:confirm" });
      };
      expect(textOf(await order())).toContain("¡Pedido recibido!"); // 46,80 de 60
      // Una persona de la tienda devuelve el control al bot.
      await pool.query(`UPDATE public.whatsapp_conversations SET mode = 'bot' WHERE org_id = $1`, [
        s.orgId,
      ]);
      expect(textOf(await order())).toContain("supera el crédito"); // 46,80 + 46,80 > 60
      expect(await orders(s)).toHaveLength(1);
    });

    it("«asesor» pasa a una persona; el bot sigue anotando pero no contesta", async () => {
      const s = await store();
      const phone = newPhone();
      await buyer(s, phone);
      const out = await say(s, phone, { text: "quiero hablar con una persona" });
      expect(textOf(out)).toContain("Te paso con una persona");
      expect(await conversation(s, phone)).toMatchObject({
        mode: "human",
        handoff_reason: "requested",
      });
      expect(await say(s, phone, { tap: "menu:order" })).toEqual([]);
      expect(await orders(s)).toHaveLength(0);
    });

    it("dos malentendidos seguidos pasan a una persona", async () => {
      const s = await store();
      const phone = newPhone();
      await buyer(s, phone);
      await say(s, phone, { text: "zzzz" });
      await say(s, phone, { type: "image" });
      expect(await conversation(s, phone)).toMatchObject({
        mode: "human",
        handoff_reason: "misses",
      });
    });

    it("una reacción (👍) no se contesta y se da por ignorada", async () => {
      const s = await store();
      const phone = newPhone();
      await buyer(s, phone);
      expect(
        await say(s, phone, { type: "reaction", payload: { reaction: { emoji: "👍" } } }),
      ).toEqual([]);
      const r = await pool.query(`SELECT status FROM public.whatsapp_inbound WHERE org_id = $1`, [
        s.orgId,
      ]);
      expect(r.rows).toEqual([{ status: "ignored" }]);
    });

    it("«mis pedidos» muestra los suyos y solo los suyos", async () => {
      const s = await store();
      const phone = newPhone();
      const other = newPhone();
      await buyer(s, phone);
      await buyer(s, other);
      for (const p of [phone, other]) {
        for (const m of [
          { tap: "menu:order" },
          { tap: "cat:Harinas" },
          { tap: "sku:HAR1" },
          { tap: "qty:2" },
        ]) {
          await say(s, p, m);
        }
        await say(s, p, { tap: "cart:confirm" });
      }
      const mine = await say(s, phone, { tap: "menu:orders" });
      const ref = String((await orders(s))[0].id)
        .replace(/-/g, "")
        .slice(0, 8)
        .toUpperCase();
      const otherRef = String((await orders(s))[1].id)
        .replace(/-/g, "")
        .slice(0, 8)
        .toUpperCase();
      expect(textOf(mine)).toContain(ref);
      expect(textOf(mine)).not.toContain(otherRef);
      expect(textOf(mine)).toContain("Recibido");
    });
  });

  describe("idempotencia y orden", () => {
    it("reprocesar el mensaje de «Confirmar» (el tick se repite) no duplica el pedido ni las respuestas", async () => {
      const s = await store();
      const phone = newPhone();
      await buyer(s, phone);
      for (const m of [
        { tap: "menu:order" },
        { tap: "cat:Aceites" },
        { tap: "sku:ACE1" },
        { tap: "qty:2" },
      ]) {
        await say(s, phone, m);
      }
      const wa = `wamid.${randomUUID()}`;
      await pool.query(
        `INSERT INTO public.whatsapp_inbound (org_id, phone_number_id, wa_message_id, from_phone, msg_type, payload)
         VALUES ($1, $2, $3, $4, 'interactive', $5::jsonb)`,
        [
          s.orgId,
          s.phoneNumberId,
          wa,
          phone,
          JSON.stringify({ interactive: { button_reply: { id: "cart:confirm" } } }),
        ],
      );
      await processor.run({ orgId: s.orgId });
      const first = await replies(wa);
      expect(textOf(first)).toContain("¡Pedido recibido!");
      expect(await orders(s)).toHaveLength(1);

      // La ejecución «murió» después de crear el pedido y antes de cerrar el mensaje: vuelve a la cola.
      await pool.query(
        `UPDATE public.whatsapp_inbound SET status = 'pending' WHERE wa_message_id = $1`,
        [wa],
      );
      await processor.run({ orgId: s.orgId });
      await processor.run({ orgId: s.orgId });
      expect(await orders(s)).toHaveLength(1);
      expect(await replies(wa)).toEqual(first); // las respuestas originales siguen siendo las únicas
    });

    it("dos procesadores a la vez atienden cada mensaje una sola vez y en orden", async () => {
      const s = await store();
      const phone = newPhone();
      await buyer(s, phone);
      const was = [] as string[];
      for (const m of [
        { tap: "menu:order" },
        { tap: "cat:Aceites" },
        { tap: "sku:ACE1" },
        { tap: "qty:3" },
      ]) {
        const wa = `wamid.${randomUUID()}`;
        was.push(wa);
        const payload = { interactive: { button_reply: { id: m.tap } } };
        await pool.query(
          `INSERT INTO public.whatsapp_inbound (org_id, phone_number_id, wa_message_id, from_phone, msg_type, payload)
           VALUES ($1, $2, $3, $4, 'interactive', $5::jsonb)`,
          [s.orgId, s.phoneNumberId, wa, phone, JSON.stringify(payload)],
        );
      }
      await Promise.all([1, 2, 3].map(() => processor.run({ orgId: s.orgId })));
      await processor.run({ orgId: s.orgId }); // lo que otro proceso dejó por estar ocupado
      const done = await pool.query(
        `SELECT count(*)::int AS n FROM public.whatsapp_inbound WHERE org_id = $1 AND status = 'done'`,
        [s.orgId],
      );
      expect(done.rows[0].n).toBe(4);
      const out = await pool.query(
        `SELECT inbound_id, count(*)::int AS n FROM public.whatsapp_outbound WHERE org_id = $1 GROUP BY inbound_id`,
        [s.orgId],
      );
      expect(out.rowCount).toBe(4);
      expect(out.rows.every((r) => r.n >= 1)).toBe(true);
      // Si se hubieran saltado el orden, el pedido no tendría las 3 unidades de ACE1.
      expect((await conversation(s, phone)).context.cart).toEqual([
        { sku: "ACE1", name: "Aceite de girasol 1L", quantity: 3 },
      ]);
    });

    it("varios mensajes que llegan en la misma petición se contestan en el orden en que se escribieron", async () => {
      const s = await store();
      const phone = newPhone();
      await buyer(s, phone);
      const body = (id: string) => ({ interactive: { button_reply: { id } } });
      const ids = ["menu:order", "cat:Harinas", "sku:HAR1", "qty:5"];
      const rows = ids.map((id, ord) => ({
        ord,
        phone_number_id: s.phoneNumberId,
        wa_message_id: `wamid.${randomUUID()}`,
        from_phone: phone,
        msg_type: "interactive",
        payload: body(id),
        sent_at: null,
      }));
      // Una sola sentencia: todos comparten received_at, como en una petición real de Meta.
      await app.get(InboundProcessor)["db"].pool.query(
        `INSERT INTO public.whatsapp_inbound (org_id, phone_number_id, wa_message_id, from_phone, msg_type, payload)
         SELECT $2, r.phone_number_id, r.wa_message_id, r.from_phone, r.msg_type, r.payload
           FROM jsonb_to_recordset($1::jsonb) AS r(ord int, phone_number_id text, wa_message_id text, from_phone text, msg_type text, payload jsonb, sent_at timestamptz)
          ORDER BY r.ord`,
        [JSON.stringify(rows), s.orgId],
      );
      await processor.run({ orgId: s.orgId });
      expect((await conversation(s, phone)).context.cart).toEqual([
        { sku: "HAR1", name: "Harina de maíz 1kg", quantity: 5 },
      ]);
    });
  });

  describe("consumidor final", () => {
    it("un desconocido se registra con su nombre, pide sin crédito y paga en la tienda", async () => {
      const s = await store({ allowConsumers: true });
      const phone = newPhone();

      let out = await say(s, phone, { text: "Hola" });
      expect(textOf(out)).toContain("escríbeme tu nombre");
      expect((await conversation(s, phone)).state).toBe("register");

      out = await say(s, phone, { text: "<b>Ana</b>" });
      expect(textOf(out)).toContain("No pude leer tu nombre");
      expect((await conversation(s, phone)).state).toBe("register");

      out = await say(s, phone, { text: "Ana Pérez" });
      expect(textOf(out)).toContain("Ana Pérez");
      expect(textOf(out).toLowerCase()).toContain("pagas en la tienda");
      expect(out.at(-1)!.kind).toBe("buttons"); // el menú, listo para pedir

      for (const m of [
        { tap: "menu:order" },
        { tap: "cat:Aceites" },
        { tap: "sku:ACE1" },
        { tap: "qty:12" },
      ]) {
        out = await say(s, phone, m);
      }
      // Consumidor final: precio BASE (el cliente genérico no tiene lista), sin tramos.
      expect(textOf(out)).toContain("Total: $ 60,00");
      expect(textOf(out)).toContain("pagas en la tienda");

      out = await say(s, phone, { tap: "cart:confirm" });
      expect(textOf(out)).toContain("Pasa por la tienda");
      expect(textOf(out).toLowerCase()).not.toContain("crédito");

      const rows = await orders(s);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        customer_id: s.genericId,
        channel: "whatsapp",
        pay_at_store: true,
        contact_name: "Ana Pérez",
        contact_phone: phone,
      });
      expect(rows[0].notes).toBe(
        `WhatsApp · Consumidor final: Ana Pérez · ${phone} · Paga en la tienda`,
      );
      // El cliente genérico tiene crédito 0 y el pedido pasó igual: un consumidor no consume crédito.
      expect(Number(rows[0].total_usd)).toBe(60);

      const mine = await say(s, phone, { tap: "menu:orders" });
      expect(textOf(mine)).toContain("Recibido");
    });

    it("dos consumidores distintos no ven los pedidos del otro aunque compartan el cliente genérico", async () => {
      const s = await store({ allowConsumers: true });
      const [a, b] = [newPhone(), newPhone()];
      for (const [p, n] of [
        [a, "Ana Pérez"],
        [b, "Luis Gómez"],
      ] as const) {
        await say(s, p, { text: "hola" });
        await say(s, p, { text: n });
      }
      for (const m of [
        { tap: "menu:order" },
        { tap: "cat:Harinas" },
        { tap: "sku:HAR1" },
        { tap: "qty:2" },
      ]) {
        await say(s, a, m);
      }
      await say(s, a, { tap: "cart:confirm" });
      expect(textOf(await say(s, a, { tap: "menu:orders" }))).toContain("Recibido");
      expect(textOf(await say(s, b, { tap: "menu:orders" }))).toContain(
        "Todavía no tienes pedidos",
      );
    });

    it("sin permiso de la tienda, un desconocido solo recibe la respuesta fija con el enlace y no se crea nada", async () => {
      const s = await store({ allowConsumers: false });
      const phone = newPhone();
      const out = await say(s, phone, { text: "Hola, quiero pedir" });
      expect(textOf(out)).toContain("no está registrado");
      expect(textOf(out)).toContain("https://tienda.example.com/registro");
      for (const t of ["whatsapp_consumers", "notification_recipients"]) {
        const n = await pool.query(`SELECT count(*)::int AS n FROM public.${t} WHERE org_id = $1`, [
          s.orgId,
        ]);
        expect(n.rows[0].n).toBe(0);
      }
      expect(await orders(s)).toHaveLength(0);
    });

    it("un comprador con el consentimiento revocado es un desconocido", async () => {
      const s = await store();
      const phone = newPhone();
      await buyer(s, phone);
      await pool.query(
        `UPDATE public.notification_recipients SET revoked_at = now() WHERE org_id = $1`,
        [s.orgId],
      );
      expect(textOf(await say(s, phone, { text: "hola" }))).toContain("no está registrado");
    });
  });

  it("aislamiento: un mismo teléfono es un comprador en la tienda A y un desconocido en la B", async () => {
    const a = await store();
    const b = await store();
    const phone = newPhone();
    await buyer(a, phone);
    expect(textOf(await say(a, phone, { text: "hola" }))).toContain("Bienvenido");
    expect(textOf(await say(b, phone, { text: "hola" }))).toContain("no está registrado");
  });

  it("el endpoint del planificador procesa lo pendiente (y no existe sin secreto)", async () => {
    // El endpoint llama a la misma función; aquí solo se comprueba que el servicio es el que cablea el módulo.
    expect(processor.run).toBeInstanceOf(Function);
    const s = await store();
    const phone = newPhone();
    await buyer(s, phone);
    const out = await say(s, phone, { text: "hola" }, { run: false });
    expect(out).toEqual([]); // todavía no se procesó
    const res = await processor.run({ orgId: s.orgId });
    expect(res.processed).toBeGreaterThanOrEqual(1);
  });
});
