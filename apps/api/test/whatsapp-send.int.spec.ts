import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { Pool } from "pg";
import { AppModule } from "../src/app.module";
import type { SendResult } from "../src/notifications/notifier";
import { CHAT_CLIENT, type ChatClient } from "../src/whatsapp-bot/chat-client";
import type { Out } from "../src/whatsapp-bot/conversation/out";
import { InboundProcessor } from "../src/whatsapp-bot/inbound-processor.service";
import { OutboundSender } from "../src/whatsapp-bot/outbound-sender.service";
import { configureApp } from "../src/setup";
import { cleanup, createTenant, newPool } from "./helpers";

type Call =
  | { via: "freeform"; phoneNumberId: string; to: string; out: Out }
  | {
      via: "template";
      phoneNumberId: string;
      to: string;
      name: string;
      language: string;
      params: readonly string[];
    };

/** Cliente de WhatsApp falso: anota lo que se le manda y responde lo que la prueba programe. */
class FakeChat implements ChatClient {
  configured = true;
  calls: Call[] = [];
  script: SendResult[] = [];
  delayMs = 0;
  private n = 0;
  isConfigured() {
    return this.configured;
  }
  private async answer(): Promise<SendResult> {
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    return (
      this.script.shift() ?? {
        ok: true,
        providerMessageId: `wamid.fake-${++this.n}-${randomUUID()}`,
      }
    );
  }
  async sendFreeform(i: { phoneNumberId: string; to: string; out: Out }) {
    this.calls.push({ via: "freeform", ...i });
    return this.answer();
  }
  async sendTemplate(i: {
    phoneNumberId: string;
    to: string;
    name: string;
    language: string;
    params: readonly string[];
  }) {
    this.calls.push({ via: "template", ...i });
    return this.answer();
  }
}

const ENV = {
  WHATSAPP_BOT_PHONE_LIMIT: "4",
  WHATSAPP_BOT_OUTBOUND_PER_HOUR: "3",
  WHATSAPP_MAX_ATTEMPTS: "3",
};

let seq = 0;
const newPhone = () => `+5841${String(Date.now()).slice(-6)}${String(++seq).padStart(2, "0")}`;
let pnSeq = 0;
const newPhoneNumberId = () =>
  `7${String(Date.now()).slice(-9)}${String(++pnSeq).padStart(5, "0")}`;

describe("envío del bot por WhatsApp (Postgres real, cliente falso)", () => {
  let app: INestApplication;
  let pool: Pool;
  let chat: FakeChat;
  let processor: InboundProcessor;
  let sender: OutboundSender;
  const orgs: string[] = [];
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    for (const [k, v] of Object.entries(ENV)) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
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
    sender = app.get(OutboundSender);
  });

  afterAll(async () => {
    await cleanup(pool, orgs, []);
    await app.close();
    await pool.end();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  beforeEach(() => {
    chat.calls = [];
    chat.script = [];
    chat.configured = true;
    chat.delayMs = 0;
  });

  async function store(opts: { numbers?: number } = {}) {
    const t = await createTenant(pool);
    orgs.push(t.orgId);
    const ids: string[] = [];
    for (let i = 0; i < (opts.numbers ?? 1); i += 1) {
      const id = newPhoneNumberId();
      ids.push(id);
      await pool.query(
        `INSERT INTO public.whatsapp_numbers (phone_number_id, org_id) VALUES ($1, $2)`,
        [id, t.orgId],
      );
    }
    return { orgId: t.orgId, phoneNumberId: ids[0]! };
  }

  const conversation = (orgId: string, phone: string, lastInboundAgo: number | null) =>
    pool.query(
      `INSERT INTO public.whatsapp_conversations (org_id, phone, last_inbound_at)
       VALUES ($1, $2, CASE WHEN $3::bigint IS NULL THEN NULL ELSE now() - make_interval(secs => $3::bigint / 1000.0) END)
       ON CONFLICT (org_id, phone) DO UPDATE SET last_inbound_at = EXCLUDED.last_inbound_at`,
      [orgId, phone, lastInboundAgo],
    );

  const HOUR = 3_600_000;
  type Row = {
    author?: "bot" | "staff";
    text?: string;
    ageMs?: number;
    phoneNumberId?: string | null;
  };
  async function enqueue(orgId: string, phone: string, rows: Row[], defaultPn: string | null) {
    const ids: string[] = [];
    for (const r of rows) {
      const res = await pool.query<{ id: string }>(
        `INSERT INTO public.whatsapp_outbound (org_id, phone, kind, body, author, phone_number_id, created_at)
         VALUES ($1, $2, 'text', $3::jsonb, $4, $5, now() - make_interval(secs => $6::bigint / 1000.0)) RETURNING id`,
        [
          orgId,
          phone,
          JSON.stringify({ kind: "text", text: r.text ?? "hola" }),
          r.author ?? "bot",
          r.phoneNumberId === undefined ? defaultPn : r.phoneNumberId,
          r.ageMs ?? 0,
        ],
      );
      ids.push(res.rows[0]!.id);
    }
    return ids;
  }
  const rowOf = async (id: string) =>
    (
      await pool.query(
        `SELECT status, attempts, wa_message_id, error_detail, via_template, sent_at FROM public.whatsapp_outbound WHERE id = $1`,
        [id],
      )
    ).rows[0];

  describe("una conversación real", () => {
    it("la respuesta del bot sale por el número que recibió el mensaje y se anota como enviada", async () => {
      const s = await store();
      const phone = newPhone();
      const wa = `wamid.${randomUUID()}`;
      await pool.query(
        `INSERT INTO public.whatsapp_inbound (org_id, phone_number_id, wa_message_id, from_phone, msg_type, payload)
         VALUES ($1, $2, $3, $4, 'text', '{"text":{"body":"hola"}}')`,
        [s.orgId, s.phoneNumberId, wa, phone],
      );
      await processor.run({ orgId: s.orgId });
      const res = await sender.run({ orgId: s.orgId });
      expect(res.sent).toBeGreaterThan(0);
      expect(chat.calls.length).toBe(res.sent);
      for (const c of chat.calls) {
        expect(c.via).toBe("freeform");
        expect(c.phoneNumberId).toBe(s.phoneNumberId);
        expect(c.to).toBe(phone);
      }
      const rows = (
        await pool.query(
          `SELECT status, wa_message_id, sent_at FROM public.whatsapp_outbound WHERE org_id = $1`,
          [s.orgId],
        )
      ).rows;
      expect(rows.length).toBe(res.sent);
      expect(rows.every((r) => r.status === "sent" && r.wa_message_id && r.sent_at)).toBe(true);

      // Una segunda pasada no reenvía nada.
      chat.calls = [];
      expect(await sender.run({ orgId: s.orgId })).toEqual({
        sent: 0,
        failed: 0,
        retried: 0,
        dropped: 0,
      });
      expect(chat.calls).toEqual([]);
    });
  });

  describe("orden y exactitud", () => {
    it("los mensajes de un teléfono salen en orden", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 1000);
      await enqueue(
        s.orgId,
        phone,
        [{ text: "uno" }, { text: "dos" }, { text: "tres" }],
        s.phoneNumberId,
      );
      await sender.run({ orgId: s.orgId });
      expect(
        chat.calls.map((c) => (c.via === "freeform" && c.out.kind === "text" ? c.out.text : "?")),
      ).toEqual(["uno", "dos", "tres"]);
    });

    it("dos pasadas a la vez envían cada mensaje UNA sola vez", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 1000);
      await enqueue(s.orgId, phone, [{ text: "a" }, { text: "b" }], s.phoneNumberId);
      chat.delayMs = 150;
      const [r1, r2] = await Promise.all([
        sender.run({ orgId: s.orgId }),
        sender.run({ orgId: s.orgId }),
      ]);
      expect(chat.calls).toHaveLength(2);
      expect(r1.sent + r2.sent).toBe(2);
    });

    it("un fallo transitorio detiene lo siguiente del teléfono (no se desordena) y se reintenta", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 1000);
      const [a, b] = await enqueue(s.orgId, phone, [{ text: "a" }, { text: "b" }], s.phoneNumberId);
      chat.script = [{ ok: false, permanent: false, error: "red caída" }];
      const first = await sender.run({ orgId: s.orgId });
      expect(first).toMatchObject({ sent: 0, retried: 1 });
      expect(chat.calls).toHaveLength(1); // «b» no se intentó
      expect(await rowOf(a!)).toMatchObject({
        status: "pending",
        attempts: 1,
        error_detail: "red caída",
      });
      expect((await rowOf(b!)).status).toBe("pending");

      // Aún no toca (espera creciente): nada sale.
      expect(await sender.run({ orgId: s.orgId })).toMatchObject({ sent: 0 });
      await pool.query(
        `UPDATE public.whatsapp_outbound SET next_attempt_at = now() WHERE id = $1`,
        [a],
      );
      expect(await sender.run({ orgId: s.orgId })).toMatchObject({ sent: 2 });
      expect(
        chat.calls
          .map((c) => (c.via === "freeform" && c.out.kind === "text" ? c.out.text : "?"))
          .slice(1),
      ).toEqual(["a", "b"]);
    });

    it("respeta Retry-After del proveedor si pide esperar más", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 1000);
      const [a] = await enqueue(s.orgId, phone, [{}], s.phoneNumberId);
      chat.script = [{ ok: false, permanent: false, error: "límite", retryAfterSeconds: 600 }];
      await sender.run({ orgId: s.orgId });
      const wait = (
        await pool.query(
          `SELECT extract(epoch FROM next_attempt_at - now())::int AS s FROM public.whatsapp_outbound WHERE id = $1`,
          [a],
        )
      ).rows[0].s;
      expect(wait).toBeGreaterThan(590);
    });

    it("un fallo permanente cierra ese mensaje y los demás siguen saliendo", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 1000);
      const [a, b] = await enqueue(s.orgId, phone, [{ text: "a" }, { text: "b" }], s.phoneNumberId);
      chat.script = [{ ok: false, permanent: true, error: "token vencido" }];
      const res = await sender.run({ orgId: s.orgId });
      expect(res).toMatchObject({ failed: 1, sent: 1 });
      expect(await rowOf(a!)).toMatchObject({ status: "failed", error_detail: "token vencido" });
      expect((await rowOf(b!)).status).toBe("sent");
    });

    it("agota los intentos y queda fallido", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 1000);
      const [a] = await enqueue(s.orgId, phone, [{}], s.phoneNumberId);
      for (let i = 0; i < 3; i += 1) {
        chat.script = [{ ok: false, permanent: false, error: "sigue caído" }];
        await pool.query(
          `UPDATE public.whatsapp_outbound SET next_attempt_at = now() WHERE id = $1`,
          [a],
        );
        await sender.run({ orgId: s.orgId });
      }
      expect(await rowOf(a!)).toMatchObject({ status: "failed", attempts: 3 });
    });

    it("un envío que se quedó «sending» (la función murió) vuelve a la cola", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 1000);
      const [a] = await enqueue(s.orgId, phone, [{}], s.phoneNumberId);
      await pool.query(
        `UPDATE public.whatsapp_outbound SET status = 'sending', claimed_at = now() - interval '5 minutes' WHERE id = $1`,
        [a],
      );
      expect(await sender.run({ orgId: s.orgId })).toMatchObject({ sent: 1 });
    });

    it("sin credenciales no reclama nada: lo pendiente espera", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 1000);
      const [a] = await enqueue(s.orgId, phone, [{}], s.phoneNumberId);
      chat.configured = false;
      expect(await sender.run({ orgId: s.orgId })).toEqual({
        sent: 0,
        failed: 0,
        retried: 0,
        dropped: 0,
      });
      expect((await rowOf(a!)).status).toBe("pending");
    });
  });

  describe("ventana de 24 h", () => {
    it("una persona de la tienda escribe libre dentro de la ventana", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 20 * HOUR);
      await enqueue(s.orgId, phone, [{ author: "staff", text: "te ayudo" }], s.phoneNumberId);
      await sender.run({ orgId: s.orgId });
      expect(chat.calls).toHaveLength(1);
      expect(chat.calls[0]!.via).toBe("freeform");
    });

    it("fuera de la ventana sale la plantilla de reapertura con el nombre de la tienda, no el contenido", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 25 * HOUR);
      const [a] = await enqueue(
        s.orgId,
        phone,
        [{ author: "staff", text: "secreto interno" }],
        s.phoneNumberId,
      );
      await sender.run({ orgId: s.orgId });
      expect(chat.calls).toHaveLength(1);
      const c = chat.calls[0]!;
      expect(c).toMatchObject({
        via: "template",
        name: "erp_bridge_reanudar_chat",
        language: "es",
        phoneNumberId: s.phoneNumberId,
      });
      if (c.via === "template") expect(c.params).toHaveLength(1);
      expect(await rowOf(a!)).toMatchObject({ status: "sent", via_template: true });
    });

    it("una conversación sin ningún mensaje del cliente también usa la plantilla", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, null);
      await enqueue(s.orgId, phone, [{ author: "staff" }], s.phoneNumberId);
      await sender.run({ orgId: s.orgId });
      expect(chat.calls[0]!.via).toBe("template");
    });

    it("una respuesta del bot que lleva más de 15 minutos en cola caduca en vez de enviarse", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 1000);
      const [a] = await enqueue(s.orgId, phone, [{ ageMs: 20 * 60_000 }], s.phoneNumberId);
      const res = await sender.run({ orgId: s.orgId });
      expect(res.dropped).toBe(1);
      expect(chat.calls).toHaveLength(0);
      expect(await rowOf(a!)).toMatchObject({ status: "expired" });
    });

    it("el bot nunca reabre una conversación cerrada con plantilla", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 30 * HOUR);
      const [a] = await enqueue(s.orgId, phone, [{ author: "bot" }], s.phoneNumberId);
      await sender.run({ orgId: s.orgId });
      expect(chat.calls).toHaveLength(0);
      expect((await rowOf(a!)).status).toBe("expired");
    });
  });

  describe("por qué número se envía", () => {
    it("un mensaje del personal sin número usa el único de la organización", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 1000);
      await enqueue(s.orgId, phone, [{ author: "staff", phoneNumberId: null }], null);
      await sender.run({ orgId: s.orgId });
      expect(chat.calls[0]).toMatchObject({ phoneNumberId: s.phoneNumberId });
    });

    it("con varios números y sin saber cuál, falla en vez de adivinar", async () => {
      const s = await store({ numbers: 2 });
      const phone = newPhone();
      await conversation(s.orgId, phone, 1000);
      const [a] = await enqueue(s.orgId, phone, [{ author: "staff", phoneNumberId: null }], null);
      await sender.run({ orgId: s.orgId });
      expect(chat.calls).toHaveLength(0);
      expect(await rowOf(a!)).toMatchObject({ status: "failed" });
    });
  });

  describe("anti-abuso por teléfono", () => {
    it("tope de mensajes del bot por hora a un teléfono: lo demás se omite", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 1000);
      const ids = await enqueue(s.orgId, phone, [{}, {}, {}, {}, {}], s.phoneNumberId);
      const res = await sender.run({ orgId: s.orgId });
      expect(res).toMatchObject({ sent: 3, dropped: 2 });
      expect((await rowOf(ids[4]!)).status).toBe("skipped");
    });

    it("el tope no frena a una persona de la tienda", async () => {
      const s = await store();
      const phone = newPhone();
      await conversation(s.orgId, phone, 1000);
      await enqueue(s.orgId, phone, [{}, {}, {}], s.phoneNumberId);
      await sender.run({ orgId: s.orgId });
      await enqueue(s.orgId, phone, [{ author: "staff", text: "yo" }], s.phoneNumberId);
      const res = await sender.run({ orgId: s.orgId });
      expect(res.sent).toBe(1);
    });

    it("entrantes: pasado el límite hay UN aviso y después se descarta sin responder", async () => {
      const s = await store();
      const phone = newPhone();
      const say = async (n: number) => {
        const wa = `wamid.${randomUUID()}`;
        await pool.query(
          `INSERT INTO public.whatsapp_inbound (org_id, phone_number_id, wa_message_id, from_phone, msg_type, payload)
           VALUES ($1, $2, $3, $4, 'text', $5::jsonb)`,
          [s.orgId, s.phoneNumberId, wa, phone, JSON.stringify({ text: { body: `m${n}` } })],
        );
        await processor.run({ orgId: s.orgId });
        return (
          await pool.query(
            `SELECT i.status, (SELECT count(*)::int FROM public.whatsapp_outbound o WHERE o.inbound_id = i.id) AS replies,
                    (SELECT o.body->>'text' FROM public.whatsapp_outbound o WHERE o.inbound_id = i.id ORDER BY seq LIMIT 1) AS first
               FROM public.whatsapp_inbound i WHERE i.wa_message_id = $1`,
            [wa],
          )
        ).rows[0] as { status: string; replies: number; first: string | null };
      };
      for (let n = 1; n <= 4; n += 1) expect((await say(n)).replies).toBeGreaterThan(0);
      const warn = await say(5);
      expect(warn.status).toBe("done");
      expect(warn.replies).toBe(1);
      expect(warn.first).toContain("muy rápido");
      for (const n of [6, 7]) expect(await say(n)).toMatchObject({ status: "ignored", replies: 0 });
    });
  });
});
