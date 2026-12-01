import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { Pool } from "pg";
import { AppModule } from "../src/app.module";
import { configureApp, setupDocs } from "../src/setup";
import { signBody } from "../src/whatsapp-bot/signature";
import { cleanup, createTenant, newPool } from "./helpers";

// Valores de prueba generados en cada corrida: nada de credenciales fijas en el repositorio.
const APP_SECRET = randomUUID().replace(/-/g, "");
const VERIFY_TOKEN = `verify-${randomUUID()}`;

async function appWith(env: Record<string, string | undefined>): Promise<INestApplication> {
  const before: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    before[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    // `rawBody: true` igual que main.ts y serverless.ts: la firma se calcula sobre los bytes exactos.
    const app = moduleRef.createNestApplication({ bodyParser: false, rawBody: true });
    configureApp(app);
    setupDocs(app, { docsEnabled: true });
    await app.init();
    return app;
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

let seq = 0;
function uniquePhoneNumberId(): string {
  // 15 dígitos únicos por prueba (el campo es numérico en Meta).
  return `9${String(Date.now()).slice(-9)}${String(++seq).padStart(5, "0")}`;
}

function webhookBody(
  phoneNumberId: string,
  messages: unknown[],
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "58412000000", phone_number_id: phoneNumberId },
              messages,
              ...extra,
            },
          },
        ],
      },
    ],
  });
}

const text = (id: string, from = "584141234567", body = "hola") => ({
  from,
  id,
  timestamp: "1764547200",
  type: "text",
  text: { body },
});

describe("webhook entrante de WhatsApp (Postgres real)", () => {
  let pool: Pool;
  let app: INestApplication;
  let off: INestApplication;
  const orgs: string[] = [];

  beforeAll(async () => {
    pool = newPool();
    app = await appWith({ WHATSAPP_APP_SECRET: APP_SECRET, WHATSAPP_VERIFY_TOKEN: VERIFY_TOKEN });
    off = await appWith({ WHATSAPP_APP_SECRET: undefined, WHATSAPP_VERIFY_TOKEN: undefined });
  });

  afterAll(async () => {
    await cleanup(pool, orgs);
    await app.close();
    await off.close();
    await pool.end();
  });

  async function orgWithNumber(opts: { isActive?: boolean } = {}) {
    const t = await createTenant(pool, { isActive: opts.isActive });
    orgs.push(t.orgId);
    const phoneNumberId = uniquePhoneNumberId();
    await pool.query(
      `INSERT INTO public.whatsapp_numbers (phone_number_id, org_id) VALUES ($1, $2)`,
      [phoneNumberId, t.orgId],
    );
    return { ...t, phoneNumberId };
  }

  const rows = async (waId: string) =>
    (
      await pool.query(
        `SELECT org_id, phone_number_id, from_phone, msg_type, status, payload, sent_at
           FROM public.whatsapp_inbound WHERE wa_message_id = $1`,
        [waId],
      )
    ).rows;

  const post = (a: INestApplication, raw: string, signature?: string | null) => {
    const req = request(a.getHttpServer())
      .post("/v1/webhooks/whatsapp")
      .set("content-type", "application/json");
    if (signature !== null)
      req.set("x-hub-signature-256", signature ?? signBody(APP_SECRET, Buffer.from(raw)));
    return req.send(raw);
  };

  describe("GET: verificación del webhook (hub.challenge)", () => {
    const verify = (a: INestApplication, q: Record<string, string>) =>
      request(a.getHttpServer()).get("/v1/webhooks/whatsapp").query(q);

    it("con el token correcto devuelve el desafío como texto plano", async () => {
      const res = await verify(app, {
        "hub.mode": "subscribe",
        "hub.verify_token": VERIFY_TOKEN,
        "hub.challenge": "1158201444",
      });
      expect(res.status).toBe(200);
      expect(res.text).toBe("1158201444");
      expect(res.headers["content-type"]).toMatch(/text\/plain/);
    });

    it.each([
      [
        "token incorrecto",
        { "hub.mode": "subscribe", "hub.verify_token": "no", "hub.challenge": "1" },
      ],
      ["sin token", { "hub.mode": "subscribe", "hub.challenge": "1" }],
      [
        "modo distinto",
        { "hub.mode": "unsubscribe", "hub.verify_token": VERIFY_TOKEN, "hub.challenge": "1" },
      ],
      [
        "desafío con HTML",
        {
          "hub.mode": "subscribe",
          "hub.verify_token": VERIFY_TOKEN,
          "hub.challenge": "<script>1</script>",
        },
      ],
      ["sin desafío", { "hub.mode": "subscribe", "hub.verify_token": VERIFY_TOKEN }],
    ])("%s: 403", async (_n, q) => {
      expect((await verify(app, q)).status).toBe(403);
    });

    it("sin WHATSAPP_VERIFY_TOKEN configurado la ruta no existe (404), aunque se mande un token", async () => {
      const res = await verify(off, {
        "hub.mode": "subscribe",
        "hub.verify_token": VERIFY_TOKEN,
        "hub.challenge": "1",
      });
      expect(res.status).toBe(404);
    });
  });

  describe("POST: mensajes entrantes", () => {
    it("con firma válida anota el mensaje en la organización dueña del número y responde 200", async () => {
      const o = await orgWithNumber();
      const wa = `wamid.${randomUUID()}`;
      const res = await post(app, webhookBody(o.phoneNumberId, [text(wa)]));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ received: 1, duplicates: 0, ignored: 0 });
      const r = await rows(wa);
      expect(r).toHaveLength(1);
      expect(r[0]).toMatchObject({
        org_id: o.orgId,
        phone_number_id: o.phoneNumberId,
        from_phone: "+584141234567",
        msg_type: "text",
        status: "pending",
      });
      expect(r[0].payload.text.body).toBe("hola");
      expect(new Date(r[0].sent_at).toISOString()).toBe("2025-12-01T00:00:00.000Z");
    });

    it("la firma se calcula sobre los bytes exactos: el JSON con espacios y otro orden también vale", async () => {
      const o = await orgWithNumber();
      const wa = `wamid.${randomUUID()}`;
      const pretty = JSON.stringify(JSON.parse(webhookBody(o.phoneNumberId, [text(wa)])), null, 4);
      const res = await post(app, pretty);
      expect(res.status).toBe(200);
      expect(await rows(wa)).toHaveLength(1);
    });

    it("firma inválida: 401 y no se guarda nada", async () => {
      const o = await orgWithNumber();
      const wa = `wamid.${randomUUID()}`;
      const raw = webhookBody(o.phoneNumberId, [text(wa)]);
      for (const sig of [
        signBody("otro-secreto", Buffer.from(raw)),
        "sha256=" + "0".repeat(64),
        "basura",
        "",
        null, // cabecera ausente
      ]) {
        const res = await post(app, raw, sig);
        expect(res.status).toBe(401);
      }
      expect(await rows(wa)).toHaveLength(0);
    });

    it("una firma válida del cuerpo original no sirve para un cuerpo alterado", async () => {
      const o = await orgWithNumber();
      const wa = `wamid.${randomUUID()}`;
      const original = webhookBody(o.phoneNumberId, [text(wa, "584141234567", "hola")]);
      const sig = signBody(APP_SECRET, Buffer.from(original));
      const tampered = webhookBody(o.phoneNumberId, [
        text(wa, "584141234567", "quiero todo gratis"),
      ]);
      expect((await post(app, tampered, sig)).status).toBe(401);
      expect(await rows(wa)).toHaveLength(0);
    });

    it("sin WHATSAPP_APP_SECRET la ruta no existe (404): nada se acepta aunque venga firmado", async () => {
      const o = await orgWithNumber();
      const wa = `wamid.${randomUUID()}`;
      const raw = webhookBody(o.phoneNumberId, [text(wa)]);
      const res = await post(off, raw);
      expect(res.status).toBe(404);
      expect(await rows(wa)).toHaveLength(0);
    });

    it("idempotencia: el mismo mensaje reenviado por Meta deja una sola fila", async () => {
      const o = await orgWithNumber();
      const wa = `wamid.${randomUUID()}`;
      const raw = webhookBody(o.phoneNumberId, [text(wa)]);
      expect((await post(app, raw)).body).toEqual({ received: 1, duplicates: 0, ignored: 0 });
      const again = await post(app, raw);
      expect(again.status).toBe(200);
      expect(again.body).toEqual({ received: 0, duplicates: 1, ignored: 0 });
      expect(await rows(wa)).toHaveLength(1);
    });

    it("idempotencia: 8 entregas simultáneas del mismo mensaje dejan una sola fila", async () => {
      const o = await orgWithNumber();
      const wa = `wamid.${randomUUID()}`;
      const raw = webhookBody(o.phoneNumberId, [text(wa)]);
      const results = await Promise.all(Array.from({ length: 8 }, () => post(app, raw)));
      expect(results.every((r) => r.status === 200)).toBe(true);
      expect(results.reduce((n, r) => n + r.body.received, 0)).toBe(1);
      expect(await rows(wa)).toHaveLength(1);
    });

    it("el mismo mensaje repetido dentro de una misma petición tampoco se duplica", async () => {
      const o = await orgWithNumber();
      const wa = `wamid.${randomUUID()}`;
      const res = await post(app, webhookBody(o.phoneNumberId, [text(wa), text(wa)]));
      expect(res.status).toBe(200);
      expect(await rows(wa)).toHaveLength(1);
    });

    it("varios mensajes en una petición: cada uno entra una vez", async () => {
      const o = await orgWithNumber();
      const ids = [0, 1, 2].map(() => `wamid.${randomUUID()}`);
      const res = await post(
        app,
        webhookBody(
          o.phoneNumberId,
          ids.map((id, i) => text(id, i === 2 ? "584149876543" : "584141234567")),
        ),
      );
      expect(res.body).toEqual({ received: 3, duplicates: 0, ignored: 0 });
      expect((await rows(ids[2]))[0].from_phone).toBe("+584149876543");
    });

    it("cada mensaje cae en la organización de SU número (aislamiento entre tiendas)", async () => {
      const a = await orgWithNumber();
      const b = await orgWithNumber();
      const wa = `wamid.${randomUUID()}`;
      const wb = `wamid.${randomUUID()}`;
      await post(app, webhookBody(a.phoneNumberId, [text(wa)]));
      await post(app, webhookBody(b.phoneNumberId, [text(wb)]));
      expect((await rows(wa))[0].org_id).toBe(a.orgId);
      expect((await rows(wb))[0].org_id).toBe(b.orgId);
    });

    describe("estados de entrega de lo que envía el bot", () => {
      async function sentMessage() {
        const o = await orgWithNumber();
        const wamid = `wamid.OUT${randomUUID()}`;
        await pool.query(
          `INSERT INTO public.whatsapp_outbound (org_id, phone, kind, body, status, wa_message_id, phone_number_id, sent_at)
         VALUES ($1, $2, 'text', '{"kind":"text","text":"hola"}', 'sent', $3, $4, now())`,
          [o.orgId, "+584141234567", wamid, o.phoneNumberId],
        );
        return { ...o, wamid };
      }
      const delivery = async (wamid: string) =>
        (
          await pool.query(
            `SELECT delivery_status, delivery_code, delivery_title
             FROM public.whatsapp_outbound WHERE wa_message_id = $1`,
            [wamid],
          )
        ).rows[0];
      const status = (
        o: { phoneNumberId: string },
        wamid: string,
        st: string,
        errors?: unknown[],
      ) =>
        post(
          app,
          webhookBody(o.phoneNumberId, [], { statuses: [{ id: wamid, status: st, errors }] }),
        );

      it("entregado y leído se guardan; un aviso repetido no cambia nada", async () => {
        const o = await sentMessage();
        expect((await status(o, o.wamid, "sent")).status).toBe(200);
        expect((await delivery(o.wamid)).delivery_status).toBeNull();
        await status(o, o.wamid, "delivered");
        expect((await delivery(o.wamid)).delivery_status).toBe("delivered");
        await status(o, o.wamid, "delivered");
        await status(o, o.wamid, "read");
        expect((await delivery(o.wamid)).delivery_status).toBe("read");
      });

      it("fuera de orden: «leído» antes que «entregado» no retrocede", async () => {
        const o = await sentMessage();
        await status(o, o.wamid, "read");
        await status(o, o.wamid, "delivered");
        await status(o, o.wamid, "failed", [{ code: 131026, title: "Message undeliverable" }]);
        expect((await delivery(o.wamid)).delivery_status).toBe("read");
      });

      it("un fallo guarda el código y el motivo; si luego se entrega, el fallo se borra", async () => {
        const o = await sentMessage();
        await status(o, o.wamid, "failed", [{ code: 131031, title: "Business Account locked" }]);
        expect(await delivery(o.wamid)).toEqual({
          delivery_status: "failed",
          delivery_code: 131031,
          delivery_title: "Business Account locked",
        });
        await status(o, o.wamid, "delivered");
        expect(await delivery(o.wamid)).toEqual({
          delivery_status: "delivered",
          delivery_code: null,
          delivery_title: null,
        });
      });

      it("avisos de un mensaje que no existe, o de otro número, no cambian nada", async () => {
        const o = await sentMessage();
        const other = await orgWithNumber();
        expect((await status(o, "wamid.NOEXISTE", "read")).status).toBe(200);
        await status(other, o.wamid, "read"); // el wamid es de otra organización
        expect((await delivery(o.wamid)).delivery_status).toBeNull();
      });

      it("varios avisos del mismo mensaje en una petición gana el más avanzado", async () => {
        const o = await sentMessage();
        const res = await post(
          app,
          webhookBody(o.phoneNumberId, [], {
            statuses: [
              { id: o.wamid, status: "read" },
              { id: o.wamid, status: "delivered" },
            ],
          }),
        );
        expect(res.status).toBe(200);
        expect((await delivery(o.wamid)).delivery_status).toBe("read");
      });

      it("sin firma válida no se guarda nada (401)", async () => {
        const o = await sentMessage();
        const raw = webhookBody(o.phoneNumberId, [], {
          statuses: [{ id: o.wamid, status: "read" }],
        });
        expect((await post(app, raw, "sha256=" + "0".repeat(64))).status).toBe(401);
        expect((await delivery(o.wamid)).delivery_status).toBeNull();
      });
    });

    it("un número que no es de ninguna organización se descarta (200, sin fila)", async () => {
      const wa = `wamid.${randomUUID()}`;
      const res = await post(app, webhookBody(uniquePhoneNumberId(), [text(wa)]));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ received: 0, duplicates: 0, ignored: 1 });
      expect(await rows(wa)).toHaveLength(0);
    });

    it("una organización desactivada no recibe nada", async () => {
      const o = await orgWithNumber({ isActive: false });
      const wa = `wamid.${randomUUID()}`;
      const res = await post(app, webhookBody(o.phoneNumberId, [text(wa)]));
      expect(res.status).toBe(200);
      expect(await rows(wa)).toHaveLength(0);
    });

    it("los estados de entrega y los cuerpos que no son de WhatsApp se confirman sin guardar nada", async () => {
      const o = await orgWithNumber();
      const status = await post(
        app,
        webhookBody(o.phoneNumberId, [], { statuses: [{ id: "wamid.X", status: "read" }] }),
      );
      expect(status.status).toBe(200);
      expect(status.body).toEqual({ received: 0, duplicates: 0, ignored: 0 });
      const other = await post(app, JSON.stringify({ object: "page", entry: [] }));
      expect(other.status).toBe(200);
      const count = await pool.query(
        `SELECT count(*)::int AS n FROM public.whatsapp_inbound WHERE org_id = $1`,
        [o.orgId],
      );
      expect(count.rows[0].n).toBe(0);
    });

    it("un mensaje malformado no impide guardar los buenos de la misma petición", async () => {
      const o = await orgWithNumber();
      const good = `wamid.${randomUUID()}`;
      const res = await post(
        app,
        webhookBody(o.phoneNumberId, [{ id: "wamid.sin-remitente", type: "text" }, text(good)]),
      );
      expect(res.status).toBe(200);
      expect(await rows(good)).toHaveLength(1);
      expect(await rows("wamid.sin-remitente")).toHaveLength(0);
    });

    it("un cuerpo que no es JSON válido ni siquiera llega al servicio (400, no se guarda nada)", async () => {
      const raw = "esto no es json";
      const res = await post(app, raw);
      expect(res.status).toBe(400);
    });
  });

  it("el webhook no aparece en la documentación pública (/openapi.json)", async () => {
    const res = await request(app.getHttpServer()).get("/openapi.json");
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.paths).some((p) => p.includes("webhooks"))).toBe(false);
  });

  it("los usuarios de la API de datos no leen ni escriben los mensajes entrantes (RLS sin acceso)", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE authenticated");
      await expect(client.query(`SELECT 1 FROM public.whatsapp_inbound`)).rejects.toThrow(
        /permission denied/,
      );
      await client.query("ROLLBACK");
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE anon");
      await expect(client.query(`SELECT 1 FROM public.whatsapp_numbers`)).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });
});
