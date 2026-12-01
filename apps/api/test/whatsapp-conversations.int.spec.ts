import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { Pool } from "pg";
import { AppModule } from "../src/app.module";
import type { SendResult } from "../src/notifications/notifier";
import { CHAT_CLIENT, type ChatClient } from "../src/whatsapp-bot/chat-client";
import type { Out } from "../src/whatsapp-bot/conversation/out";
import { InboundProcessor } from "../src/whatsapp-bot/inbound-processor.service";
import { configureApp } from "../src/setup";
import {
  cleanup,
  createCustomerUser,
  createStaffUser,
  createTenant,
  newPool,
  userToken,
} from "./helpers";

class FakeChat implements ChatClient {
  sent: Array<{ via: "freeform" | "template"; to: string; out?: Out; name?: string }> = [];
  isConfigured() {
    return true;
  }
  async sendFreeform(i: { to: string; out: Out }): Promise<SendResult> {
    this.sent.push({ via: "freeform", to: i.to, out: i.out });
    return { ok: true, providerMessageId: `wamid.${randomUUID()}` };
  }
  async sendTemplate(i: { to: string; name: string }): Promise<SendResult> {
    this.sent.push({ via: "template", to: i.to, name: i.name });
    return { ok: true, providerMessageId: `wamid.${randomUUID()}` };
  }
}

let seq = 0;
const newPhone = () => `+5841${String(Date.now()).slice(-6)}${String(++seq).padStart(2, "0")}`;
const digits = (p: string) => p.slice(1);
let pnSeq = 0;
const newPn = () => `6${String(Date.now()).slice(-9)}${String(++pnSeq).padStart(5, "0")}`;

describe("panel de conversaciones del bot (Postgres real)", () => {
  let app: INestApplication;
  let pool: Pool;
  let chat: FakeChat;
  let processor: InboundProcessor;
  const orgs: string[] = [];
  const users: string[] = [];

  beforeAll(async () => {
    pool = newPool();
    chat = new FakeChat();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CHAT_CLIENT)
      .useValue(chat)
      .compile();
    app = moduleRef.createNestApplication({ bodyParser: false, rawBody: true });
    configureApp(app);
    await app.init();
    processor = app.get(InboundProcessor);
  });
  afterAll(async () => {
    await cleanup(pool, orgs, users);
    await app.close();
    await pool.end();
  });
  beforeEach(() => {
    chat.sent = [];
  });

  async function world() {
    const t = await createTenant(pool);
    orgs.push(t.orgId);
    const pn = newPn();
    await pool.query(
      `INSERT INTO public.whatsapp_numbers (phone_number_id, org_id) VALUES ($1, $2)`,
      [pn, t.orgId],
    );
    const admin = await createStaffUser(pool, t.orgId, "admin");
    const staff = await createStaffUser(pool, t.orgId, "staff");
    users.push(admin, staff);
    const buyer = await createCustomerUser(pool, t.orgId, { creditLimit: 100 });
    users.push(buyer.userId);
    const phone = newPhone();
    await pool.query(
      `INSERT INTO public.notification_recipients (org_id, kind, user_id, customer_id, phone, consent_source)
       VALUES ($1, 'customer', $2, $3, $4, 'customer_web')`,
      [t.orgId, buyer.userId, buyer.customerId, phone],
    );
    return { orgId: t.orgId, pn, admin, staff, buyer, phone, token: userToken(admin) };
  }
  type World = Awaited<ReturnType<typeof world>>;

  async function inbound(w: World, phone: string, body: string) {
    await pool.query(
      `INSERT INTO public.whatsapp_inbound (org_id, phone_number_id, wa_message_id, from_phone, msg_type, payload)
       VALUES ($1, $2, $3, $4, 'text', $5::jsonb)`,
      [w.orgId, w.pn, `wamid.${randomUUID()}`, phone, JSON.stringify({ text: { body } })],
    );
    await processor.run({ orgId: w.orgId });
  }
  const url = (w: World, tail = "") => `/v1/orgs/${w.orgId}/whatsapp/conversations${tail}`;
  const get = (w: World, tail = "", token = w.token) =>
    request(app.getHttpServer()).get(url(w, tail)).set("authorization", `Bearer ${token}`);
  const post = (w: World, tail: string, body?: object, token = w.token) =>
    request(app.getHttpServer())
      .post(url(w, tail))
      .set("authorization", `Bearer ${token}`)
      .send(body);

  describe("ver", () => {
    it("lista la conversación con el nombre del comprador, la vista previa y la ventana abierta", async () => {
      const w = await world();
      await inbound(w, w.phone, "hola");
      const res = await get(w).expect(200);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0]).toMatchObject({
        phone: w.phone,
        name: "Cliente de prueba",
        contactKind: "customer",
        mode: "bot",
        windowOpen: true,
      });
      expect(typeof res.body.items[0].preview).toBe("string");
    });

    it("el hilo mezcla lo que dijo el cliente y lo que contestó el bot, en orden", async () => {
      const w = await world();
      await inbound(w, w.phone, "hola");
      const res = await get(w, `/${digits(w.phone)}`).expect(200);
      const authors = res.body.messages.map((m: { author: string }) => m.author);
      expect(authors[0]).toBe("customer");
      expect(authors).toContain("bot");
      expect(res.body.messages[0].text).toBe("hola");
      const times = res.body.messages.map((m: { at: string }) => m.at);
      expect([...times].sort()).toEqual(times);
    });

    it("las atendidas por una persona salen primero", async () => {
      const w = await world();
      const other = newPhone();
      await inbound(w, w.phone, "hola");
      await inbound(w, other, "hola");
      await post(w, `/${digits(other)}/take`).expect(200);
      const res = await get(w).expect(200);
      expect(res.body.items[0].phone).toBe(other);
    });

    it("un desconocido aparece sin nombre", async () => {
      const w = await world();
      const stranger = newPhone();
      await inbound(w, stranger, "hola");
      const res = await get(w).expect(200);
      const item = res.body.items.find((i: { phone: string }) => i.phone === stranger);
      expect(item).toMatchObject({ name: null, contactKind: "unknown" });
    });
  });

  describe("permisos", () => {
    it("un comprador recibe 403, un ajeno 404 y sin token 401", async () => {
      const w = await world();
      const other = await world();
      await inbound(w, w.phone, "hola");
      await get(w, "", userToken(w.buyer.userId)).expect(403);
      await get(w, "", other.token).expect(404);
      await request(app.getHttpServer()).get(url(w)).expect(401);
      await post(w, `/${digits(w.phone)}/take`, undefined, userToken(w.buyer.userId)).expect(403);
      await post(w, `/${digits(w.phone)}/take`, undefined, other.token).expect(404);
    });

    it("una conversación de otra organización no se puede tomar con la clave de esta", async () => {
      const a = await world();
      const b = await world();
      await inbound(b, b.phone, "hola");
      await post(a, `/${digits(b.phone)}/take`).expect(404);
      const row = await pool.query(
        `SELECT mode FROM public.whatsapp_conversations WHERE org_id = $1 AND phone = $2`,
        [b.orgId, b.phone],
      );
      expect(row.rows[0].mode).toBe("bot");
    });

    it("el teléfono se valida", async () => {
      const w = await world();
      await get(w, "/abc").expect(400);
      await post(w, "/123/take").expect(400);
    });
  });

  describe("tomar el control", () => {
    it("el bot calla y una persona escribe; el cliente recibe el texto", async () => {
      const w = await world();
      await inbound(w, w.phone, "hola");
      const taken = await post(w, `/${digits(w.phone)}/take`).expect(200);
      expect(taken.body).toEqual({ phone: w.phone, mode: "human", changed: true });
      expect((await post(w, `/${digits(w.phone)}/take`).expect(200)).body.changed).toBe(false);

      // El cliente sigue escribiendo: el bot no contesta.
      const before = (
        await pool.query(
          `SELECT count(*)::int AS n FROM public.whatsapp_outbound WHERE org_id = $1`,
          [w.orgId],
        )
      ).rows[0].n;
      await inbound(w, w.phone, "¿tienen aceite?");
      const after = (
        await pool.query(
          `SELECT count(*)::int AS n FROM public.whatsapp_outbound WHERE org_id = $1`,
          [w.orgId],
        )
      ).rows[0].n;
      expect(after).toBe(before);

      const sent = await post(w, `/${digits(w.phone)}/messages`, {
        text: "  Sí, claro, ¿cuántos?  ",
      }).expect(201);
      expect(sent.body.deliveredAs).toBe("text");
      // Lo que el bot había dejado en cola sale primero y luego el mensaje de la persona (en orden).
      expect(chat.sent.at(-1)).toMatchObject({
        via: "freeform",
        to: w.phone,
        out: { kind: "text", text: "Sí, claro, ¿cuántos?" },
      });

      const thread = await get(w, `/${digits(w.phone)}`).expect(200);
      const last = thread.body.messages.at(-1);
      expect(last).toMatchObject({ author: "staff", status: "sent", text: "Sí, claro, ¿cuántos?" });
      const row = await pool.query(
        `SELECT author_user_id FROM public.whatsapp_outbound WHERE id = $1`,
        [sent.body.id],
      );
      expect(row.rows[0].author_user_id).toBe(w.admin);
    });

    it("no se puede escribir sin tomar el control (409)", async () => {
      const w = await world();
      await inbound(w, w.phone, "hola");
      const res = await post(w, `/${digits(w.phone)}/messages`, { text: "hola" }).expect(409);
      expect(res.body.message.code ?? res.body.code).toBe("not_in_human_mode");
      expect(chat.sent.filter((s) => s.out?.kind === "text" && s.out.text === "hola")).toHaveLength(
        0,
      );
    });

    it("el mensaje se valida: vacío, largo o con campos de más", async () => {
      const w = await world();
      await inbound(w, w.phone, "hola");
      await post(w, `/${digits(w.phone)}/take`).expect(200);
      await post(w, `/${digits(w.phone)}/messages`, { text: "   " }).expect(400);
      await post(w, `/${digits(w.phone)}/messages`, { text: "x".repeat(1001) }).expect(400);
      await post(w, `/${digits(w.phone)}/messages`, { text: "ok", extra: 1 }).expect(400);
    });

    it("con la ventana de 24 h cerrada solo sale la plantilla y la respuesta lo avisa", async () => {
      const w = await world();
      await inbound(w, w.phone, "hola");
      await post(w, `/${digits(w.phone)}/take`).expect(200);
      await pool.query(
        `UPDATE public.whatsapp_conversations SET last_inbound_at = now() - interval '30 hours' WHERE org_id = $1 AND phone = $2`,
        [w.orgId, w.phone],
      );
      chat.sent = [];
      const res = await post(w, `/${digits(w.phone)}/messages`, { text: "te escribo" }).expect(201);
      expect(res.body.deliveredAs).toBe("template");
      expect(chat.sent).toEqual([expect.objectContaining({ via: "template", to: w.phone })]);
      const thread = await get(w, `/${digits(w.phone)}`).expect(200);
      expect(thread.body.conversation.windowOpen).toBe(false);
      expect(thread.body.messages.at(-1)).toMatchObject({ author: "staff", viaTemplate: true });
    });
  });

  describe("devolver al bot", () => {
    it("el bot vuelve a contestar desde el menú y sin el pedido a medias", async () => {
      const w = await world();
      await inbound(w, w.phone, "hola");
      await pool.query(
        `UPDATE public.whatsapp_conversations SET state = 'cart', context = '{"cart":[{"sku":"X","name":"X","quantity":2}]}' WHERE org_id = $1 AND phone = $2`,
        [w.orgId, w.phone],
      );
      await post(w, `/${digits(w.phone)}/take`).expect(200);
      const released = await post(w, `/${digits(w.phone)}/release`).expect(200);
      expect(released.body).toEqual({ phone: w.phone, mode: "bot", changed: true });
      expect((await post(w, `/${digits(w.phone)}/release`).expect(200)).body.changed).toBe(false);
      const row = (
        await pool.query(
          `SELECT state, context, mode, misses, handoff_reason, taken_by FROM public.whatsapp_conversations WHERE org_id = $1 AND phone = $2`,
          [w.orgId, w.phone],
        )
      ).rows[0];
      expect(row).toMatchObject({
        state: "menu",
        mode: "bot",
        misses: 0,
        handoff_reason: null,
        taken_by: null,
      });
      expect(row.context).toEqual({ cart: [] });

      const before = (
        await pool.query(
          `SELECT count(*)::int AS n FROM public.whatsapp_outbound WHERE org_id = $1`,
          [w.orgId],
        )
      ).rows[0].n;
      await inbound(w, w.phone, "hola");
      const after = (
        await pool.query(
          `SELECT count(*)::int AS n FROM public.whatsapp_outbound WHERE org_id = $1`,
          [w.orgId],
        )
      ).rows[0].n;
      expect(after).toBeGreaterThan(before);
    });

    it("una conversación que el bot pasó a una persona («asesor») se ve como tal y se puede devolver", async () => {
      const w = await world();
      await inbound(w, w.phone, "hola");
      await inbound(w, w.phone, "quiero hablar con un asesor");
      const res = await get(w).expect(200);
      expect(res.body.items[0]).toMatchObject({ mode: "human", handoffReason: "requested" });
      await post(w, `/${digits(w.phone)}/release`).expect(200);
      expect((await get(w).expect(200)).body.items[0]).toMatchObject({
        mode: "bot",
        handoffReason: null,
      });
    });
  });
});
