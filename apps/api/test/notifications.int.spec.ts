import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { Pool } from "pg";
import { AppModule } from "../src/app.module";
import type { AppConfig } from "../src/config";
import { DatabaseService } from "../src/database/database.module";
import type { Notifier, SendResult, TemplateMessage } from "../src/notifications/notifier";
import { NotificationsService } from "../src/notifications/notifications.service";
import { configureApp } from "../src/setup";
import {
  cleanup,
  config,
  createCustomerUser,
  createStaffUser,
  createTenant,
  newPool,
  userToken,
  type TestCustomer,
  type TestTenant,
} from "./helpers";

/** Proveedor falso: registra lo que se le manda y responde lo que la prueba programe. */
class FakeNotifier implements Notifier {
  readonly channel = "fake";
  configured = true;
  sent: TemplateMessage[] = [];
  /** Resultados programados, uno por llamada; si se acaban, éxito. */
  script: SendResult[] = [];
  private n = 0;
  isConfigured(): boolean {
    return this.configured;
  }
  async send(message: TemplateMessage): Promise<SendResult> {
    this.sent.push(message);
    return this.script.shift() ?? { ok: true, providerMessageId: `fake-${++this.n}` };
  }
}

const STAFF_PHONE = "+584140000001";
const STAFF_PHONE2 = "+584140000002";
const BUYER_PHONE = "+584140000003";

describe("avisos por WhatsApp (Postgres real, proveedor falso)", () => {
  let pool: Pool;
  let db: DatabaseService;
  const orgs: string[] = [];
  const users: string[] = [];

  let t: TestTenant;
  let customer: TestCustomer;
  let notifier: FakeNotifier;
  let service: NotificationsService;

  const cfg = (over: Partial<AppConfig["whatsapp"]> = {}): AppConfig => ({
    ...config,
    whatsapp: {
      ...config.whatsapp,
      schedulerEnabled: false,
      maxAttempts: 3,
      expireHours: 24,
      offlineAfterSeconds: 180,
      ...over,
    },
  });
  const make = (over: Partial<AppConfig["whatsapp"]> = {}) =>
    new NotificationsService(db, cfg(over), notifier);

  beforeAll(async () => {
    pool = newPool();
    db = new DatabaseService(config);
  });
  afterAll(async () => {
    await cleanup(pool, orgs, users);
    await db.onModuleDestroy();
    await pool.end();
  });

  beforeEach(async () => {
    t = await createTenant(pool);
    orgs.push(t.orgId);
    await pool.query(
      `UPDATE public.organizations SET name = 'Distribuidora Prueba' WHERE id = $1`,
      [t.orgId],
    );
    customer = await createCustomerUser(pool, t.orgId, { creditLimit: 100000 });
    users.push(customer.userId);
    await pool.query(`UPDATE public.b2b_customers SET business_name = 'Bodega Uno' WHERE id = $1`, [
      customer.customerId,
    ]);
    notifier = new FakeNotifier();
    service = make();
  });

  const enable = (org = t.orgId, enabled = true) =>
    pool.query(
      `INSERT INTO public.notification_settings (org_id, enabled) VALUES ($1, $2)
         ON CONFLICT (org_id) DO UPDATE SET enabled = EXCLUDED.enabled`,
      [org, enabled],
    );
  const addStaff = (phone = STAFF_PHONE, org = t.orgId) =>
    pool.query(
      `INSERT INTO public.notification_recipients (org_id, kind, label, phone, consent_source) VALUES ($1, 'staff', 'Gerente', $2, 'admin') RETURNING id`,
      [org, phone],
    );
  const addBuyer = (phone = BUYER_PHONE, c: TestCustomer = customer, revoked = false) =>
    pool.query(
      `INSERT INTO public.notification_recipients (org_id, kind, user_id, customer_id, phone, consent_source, revoked_at)
       VALUES ($1, 'customer', $2, $3, $4, 'customer_web', CASE WHEN $5 THEN now() ELSE NULL END) RETURNING id`,
      [t.orgId, c.userId, c.customerId, phone, revoked],
    );
  const newOrder = async (total = 12.3) =>
    (
      await pool.query<{ id: string }>(
        `INSERT INTO public.web_orders (org_id, customer_id, total_usd, exchange_rate_used, items)
         VALUES ($1, $2, $3, 40, '[{"sku":"X","quantity":1,"unit_price_usd":1}]') RETURNING id`,
        [t.orgId, customer.customerId, total],
      )
    ).rows[0]!.id;
  const outbox = async () =>
    (
      await pool.query(
        `SELECT template_key, phone, template_name, language, params, status, attempts, last_error, provider_message_id
           FROM public.notification_outbox WHERE org_id = $1 ORDER BY template_key, phone`,
        [t.orgId],
      )
    ).rows;
  const summary = (rows: { template_key: string; phone: string; status: string }[]) =>
    rows.map((r) => `${r.template_key}:${r.phone}:${r.status}`);

  describe("pedido recibido", () => {
    it("avisa al comprador y al personal con consentimiento, una sola vez, con los datos del pedido", async () => {
      await enable();
      await addStaff();
      await addBuyer();
      const order = await newOrder(12.3);
      const short = order.replace(/-/g, "").slice(0, 8).toUpperCase();

      const r1 = await service.run({ orgId: t.orgId });
      expect(r1).toMatchObject({ events: 1, queued: 2, sent: 2, failed: 0 });
      expect(summary(await outbox())).toEqual([
        `order_received_customer:${BUYER_PHONE}:sent`,
        `order_received_staff:${STAFF_PHONE}:sent`,
      ]);
      const byPhone = new Map(notifier.sent.map((m) => [m.to, m]));
      expect(byPhone.get(BUYER_PHONE)).toMatchObject({
        template: "erp_bridge_pedido_recibido",
        language: "es",
        params: [short, "$ 12,30"],
      });
      expect(byPhone.get(STAFF_PHONE)).toMatchObject({
        template: "erp_bridge_nuevo_pedido",
        params: ["Bodega Uno", short, "$ 12,30"],
      });

      // Otra pasada, y otro servicio a la vez: nada se repite.
      const again = await Promise.all([
        service.run({ orgId: t.orgId }),
        make().run({ orgId: t.orgId }),
        make().run({ orgId: t.orgId }),
      ]);
      for (const r of again) expect(r).toMatchObject({ events: 0, queued: 0, sent: 0 });
      expect(notifier.sent).toHaveLength(2);
      const ok = await outbox();
      expect(ok.every((r) => typeof r.provider_message_id === "string" && r.attempts === 1)).toBe(
        true,
      );
    });

    it("sin consentimiento NO se envía: sin fila, con el consentimiento retirado o con otro cliente", async () => {
      await enable();
      await addStaff();
      await addBuyer(BUYER_PHONE, customer, true); // retirado
      // Un comprador de OTRO cliente de la misma organización, con consentimiento: no recibe avisos de este pedido.
      const other = await createCustomerUser(pool, t.orgId);
      users.push(other.userId);
      await addBuyer("+584140000009", other);
      await newOrder();
      await service.run({ orgId: t.orgId });
      expect(summary(await outbox())).toEqual([`order_received_staff:${STAFF_PHONE}:sent`]);
      expect(notifier.sent.map((m) => m.to)).toEqual([STAFF_PHONE]);
    });

    it("sin destinatarios no se encola nada, y el evento queda procesado", async () => {
      await enable();
      await newOrder();
      expect(await service.run({ orgId: t.orgId })).toMatchObject({
        events: 1,
        queued: 0,
        sent: 0,
      });
      expect(await outbox()).toEqual([]);
      const ev = await pool.query(
        `SELECT processed_at FROM public.notification_events WHERE org_id = $1`,
        [t.orgId],
      );
      expect(ev.rows[0].processed_at).not.toBeNull();
    });

    it("con los avisos apagados no hay eventos, y al encenderlos no se envía lo anterior", async () => {
      await addStaff();
      await newOrder(); // sin ajustes
      await enable(t.orgId, false);
      await newOrder();
      await service.run({ orgId: t.orgId });
      expect(await outbox()).toEqual([]);
      await enable();
      await service.run({ orgId: t.orgId });
      expect(await outbox()).toEqual([]);
      expect(notifier.sent).toEqual([]);
      await newOrder();
      await service.run({ orgId: t.orgId });
      expect(notifier.sent).toHaveLength(1);
    });

    it("si se apagan entre el evento y su proceso, no sale nada", async () => {
      await enable();
      await addStaff();
      await newOrder();
      await enable(t.orgId, false);
      await service.run({ orgId: t.orgId });
      expect(await outbox()).toEqual([]);
    });

    it("no mezcla organizaciones: los destinatarios de otra no reciben nada", async () => {
      const other = await createTenant(pool);
      orgs.push(other.orgId);
      await enable();
      await enable(other.orgId);
      await addStaff();
      await addStaff(STAFF_PHONE2, other.orgId);
      await newOrder();
      await service.run({ orgId: t.orgId });
      expect(notifier.sent.map((m) => m.to)).toEqual([STAFF_PHONE]);
    });
  });

  describe("plantillas por organización", () => {
    it("usa el nombre y el idioma configurados y respeta las plantillas apagadas", async () => {
      await enable();
      await addStaff();
      await addBuyer();
      await pool.query(
        `INSERT INTO public.notification_templates (org_id, template_key, template_name, language, enabled) VALUES
           ($1, 'order_received_staff', 'mi_aviso_interno', 'es_ES', true),
           ($1, 'order_received_customer', 'no_se_usa', 'es', false)`,
        [t.orgId],
      );
      await newOrder();
      await service.run({ orgId: t.orgId });
      expect(notifier.sent).toHaveLength(1);
      expect(notifier.sent[0]).toMatchObject({
        to: STAFF_PHONE,
        template: "mi_aviso_interno",
        language: "es_ES",
      });
    });
  });

  describe("el pedido llega al ERP o es rechazado", () => {
    it("enviado al ERP: avisa solo al comprador, con la referencia", async () => {
      await enable();
      await addStaff();
      await addBuyer();
      const order = await newOrder();
      await service.run({ orgId: t.orgId });
      notifier.sent = [];
      await pool.query(
        `UPDATE public.web_orders SET status = 'synced_to_erp', erp_order_reference = 'PW0000007' WHERE id = $1`,
        [order],
      );
      await service.run({ orgId: t.orgId });
      expect(notifier.sent).toHaveLength(1);
      expect(notifier.sent[0]).toMatchObject({
        to: BUYER_PHONE,
        template: "erp_bridge_pedido_en_erp",
        params: [order.replace(/-/g, "").slice(0, 8).toUpperCase(), "PW0000007"],
      });
    });

    it("rechazado: el personal recibe el motivo; el comprador, un aviso sin detalles internos", async () => {
      await enable();
      await addStaff();
      await addBuyer();
      const order = await newOrder();
      await service.run({ orgId: t.orgId });
      notifier.sent = [];
      await pool.query(
        `UPDATE public.web_orders SET status = 'error', error_detail = $2 WHERE id = $1`,
        [order, 'el cliente "J-1"\nno existe en el ERP'],
      );
      await service.run({ orgId: t.orgId });
      const byPhone = new Map(notifier.sent.map((m) => [m.to, m]));
      expect(byPhone.get(STAFF_PHONE)).toMatchObject({
        template: "erp_bridge_pedido_error",
        params: [
          "Bodega Uno",
          order.replace(/-/g, "").slice(0, 8).toUpperCase(),
          'el cliente "J-1" no existe en el ERP',
        ],
      });
      expect(byPhone.get(BUYER_PHONE)).toMatchObject({
        template: "erp_bridge_pedido_rechazado",
        params: [order.replace(/-/g, "").slice(0, 8).toUpperCase()],
      });
      expect(JSON.stringify(byPhone.get(BUYER_PHONE))).not.toContain("ERP");
    });
  });

  describe("acceso aprobado", () => {
    it("avisa solo a quien pidió el acceso (si dio su consentimiento) y deja registrado su teléfono", async () => {
      await enable();
      const user = randomUUID();
      users.push(user);
      await pool.query(
        `INSERT INTO auth.users (id, aud, role, email) VALUES ($1, 'authenticated', 'authenticated', $2)`,
        [user, `${user}@test.local`],
      );
      // Otro comprador del mismo cliente, con consentimiento: no es quien pidió el acceso.
      await addBuyer();
      const taxId = `J-${Math.floor(Math.random() * 1e7)}`;
      await pool.query(`UPDATE public.b2b_customers SET tax_id = $2 WHERE id = $1`, [
        customer.customerId,
        taxId,
      ]);
      const admin = await createStaffUser(pool, t.orgId, "admin");
      users.push(admin);
      const asUser = async <T>(uid: string, fn: (c: import("pg").PoolClient) => Promise<T>) =>
        db.withUser(uid, fn);
      const req = await asUser(user, (c) =>
        c.query(
          `SELECT id FROM public.request_customer_access($1, $2, 'Mi Bodega', '+584140000044', true)`,
          [t.slug, taxId],
        ),
      );
      await asUser(admin, (c) =>
        c.query(`SELECT 1 FROM public.approve_access_request($1, NULL)`, [req.rows[0].id]),
      );
      await service.run({ orgId: t.orgId });
      expect(notifier.sent).toHaveLength(1);
      expect(notifier.sent[0]).toMatchObject({
        to: "+584140000044",
        template: "erp_bridge_acceso_aprobado",
        params: ["Distribuidora Prueba"],
      });
      const rec = await pool.query(
        `SELECT consent_source FROM public.notification_recipients WHERE org_id = $1 AND phone = '+584140000044'`,
        [t.orgId],
      );
      expect(rec.rows).toEqual([{ consent_source: "access_request" }]);
    });
  });

  describe("el bot pasa una conversación a una persona (Fase 20.2)", () => {
    const CLIENT_PHONE = BUYER_PHONE;
    const converse = () =>
      pool.query(
        `INSERT INTO public.whatsapp_conversations (org_id, phone) VALUES ($1, $2)
           ON CONFLICT (org_id, phone) DO NOTHING`,
        [t.orgId, CLIENT_PHONE],
      );
    /** Lo mismo que hace el procesador del bot al traspasar. */
    const botHandoff = (reason: string) =>
      pool.query(
        `UPDATE public.whatsapp_conversations
            SET mode = 'human', handoff_reason = $3, handoff_at = clock_timestamp()
          WHERE org_id = $1 AND phone = $2`,
        [t.orgId, CLIENT_PHONE, reason],
      );
    const handoffEvents = async () =>
      (
        await pool.query(
          `SELECT type, payload FROM public.notification_events WHERE org_id = $1 AND type = 'conversation_handoff'`,
          [t.orgId],
        )
      ).rows;

    it("avisa al personal con el nombre del cliente y el motivo, una sola vez", async () => {
      await enable();
      await addStaff();
      await addBuyer(CLIENT_PHONE);
      await converse();
      await botHandoff("requested");

      expect(await handoffEvents()).toHaveLength(1);
      const r = await service.run({ orgId: t.orgId });
      expect(r).toMatchObject({ events: 1, queued: 1, sent: 1, failed: 0 });
      expect(notifier.sent).toHaveLength(1);
      expect(notifier.sent[0]).toMatchObject({
        to: STAFF_PHONE,
        template: "erp_bridge_conversacion_asesor",
        language: "es",
        params: ["Bodega Uno", "pidió hablar con una persona"],
      });
      // Otra pasada no repite el aviso.
      expect(await service.run({ orgId: t.orgId })).toMatchObject({ events: 0, sent: 0 });
      expect(notifier.sent).toHaveLength(1);
    });

    it("si no se sabe quién es, el aviso lleva el teléfono; cada motivo tiene su frase", async () => {
      await enable();
      await addStaff();
      await converse();
      await botHandoff("credit");
      await service.run({ orgId: t.orgId });
      expect(notifier.sent[0]!.params).toEqual([
        CLIENT_PHONE,
        "su pedido supera el crédito disponible",
      ]);
    });

    it("un consumidor final registrado se muestra con su nombre", async () => {
      await enable();
      await addStaff();
      await converse();
      await pool.query(
        `INSERT INTO public.whatsapp_consumers (org_id, phone, display_name, customer_id)
         VALUES ($1, $2, 'María Pérez', $3)`,
        [t.orgId, CLIENT_PHONE, customer.customerId],
      );
      await botHandoff("misses");
      await service.run({ orgId: t.orgId });
      expect(notifier.sent[0]!.params).toEqual([
        "María Pérez",
        "el asistente no entendió sus mensajes",
      ]);
    });

    it("cuando una persona toma el control o lo devuelve, NO se avisa de lo que hizo ella", async () => {
      await enable();
      await addStaff();
      await converse();
      await pool.query(
        `UPDATE public.whatsapp_conversations
            SET mode = 'human', taken_by = $3, handoff_at = coalesce(handoff_at, now())
          WHERE org_id = $1 AND phone = $2`,
        [t.orgId, CLIENT_PHONE, customer.userId],
      );
      await pool.query(
        `UPDATE public.whatsapp_conversations
            SET mode = 'bot', handoff_reason = NULL, handoff_at = NULL, taken_by = NULL
          WHERE org_id = $1 AND phone = $2`,
        [t.orgId, CLIENT_PHONE],
      );
      expect(await handoffEvents()).toHaveLength(0);
    });

    it("un traspaso nuevo después de devolverla al bot sí vuelve a avisar", async () => {
      await enable();
      await addStaff();
      await converse();
      await botHandoff("requested");
      await pool.query(
        `UPDATE public.whatsapp_conversations
            SET mode = 'bot', handoff_reason = NULL, handoff_at = NULL, taken_by = NULL
          WHERE org_id = $1 AND phone = $2`,
        [t.orgId, CLIENT_PHONE],
      );
      await botHandoff("requested");
      expect(await handoffEvents()).toHaveLength(2);
      await service.run({ orgId: t.orgId }); // no dejar eventos pendientes para la prueba siguiente
    });

    it("con los avisos apagados no se anota nada; sin personal con consentimiento no sale nada", async () => {
      await converse();
      await botHandoff("requested");
      expect(await handoffEvents()).toHaveLength(0);
      await service.run({ orgId: t.orgId });

      await enable();
      await pool.query(
        `UPDATE public.whatsapp_conversations SET mode = 'bot', handoff_reason = NULL, handoff_at = NULL
          WHERE org_id = $1`,
        [t.orgId],
      );
      await botHandoff("blocked");
      expect(await handoffEvents()).toHaveLength(1);
      expect(await service.run({ orgId: t.orgId })).toMatchObject({
        events: 1,
        queued: 0,
        sent: 0,
      });
      expect(notifier.sent).toHaveLength(0);
    });

    it("no avisa a otra organización ni a una plantilla apagada", async () => {
      await enable();
      const other = await createTenant(pool);
      orgs.push(other.orgId);
      await addStaff(STAFF_PHONE2, other.orgId);
      await pool.query(
        `INSERT INTO public.notification_templates (org_id, template_key, enabled, template_name, language)
         VALUES ($1, 'conversation_handoff_staff', false, 'erp_bridge_conversacion_asesor', 'es')`,
        [t.orgId],
      );
      await addStaff();
      await converse();
      await botHandoff("requested");
      await service.run({ orgId: t.orgId });
      expect(notifier.sent).toHaveLength(0);
    });
  });

  describe("agente sin conexión", () => {
    const heartbeatAgo = (seconds: number) =>
      pool.query(
        `UPDATE public.organizations SET last_heartbeat_at = now() - make_interval(secs => $2::int) WHERE id = $1`,
        [t.orgId, seconds],
      );

    it("avisa al personal UNA vez por caída, y de nuevo solo después de que el agente vuelva", async () => {
      await enable();
      await addStaff();
      await heartbeatAgo(600);
      await service.run({ orgId: t.orgId });
      await service.run({ orgId: t.orgId });
      expect(notifier.sent).toHaveLength(1);
      expect(notifier.sent[0]).toMatchObject({
        to: STAFF_PHONE,
        template: "erp_bridge_agente_sin_conexion",
        params: ["Distribuidora Prueba", "10"],
      });
      // Vuelve, y se cae otra vez: segundo aviso.
      await heartbeatAgo(0);
      await service.run({ orgId: t.orgId });
      await heartbeatAgo(900);
      await service.run({ orgId: t.orgId });
      expect(notifier.sent).toHaveLength(2);
    });

    it("no avisa dentro de la ventana, a una organización sin avisos activos ni a una que nunca se conectó", async () => {
      await addStaff();
      await heartbeatAgo(600);
      await service.run({ orgId: t.orgId }); // avisos apagados
      await enable();
      await heartbeatAgo(60); // dentro de la ventana
      await service.run({ orgId: t.orgId });
      await pool.query(`UPDATE public.organizations SET last_heartbeat_at = NULL WHERE id = $1`, [
        t.orgId,
      ]);
      await service.run({ orgId: t.orgId });
      expect(notifier.sent).toEqual([]);
    });

    it("no depende del webhook: la memoria es otra columna", async () => {
      await enable();
      await addStaff();
      await heartbeatAgo(600);
      await service.run({ orgId: t.orgId });
      const row = (
        await pool.query(
          `SELECT agent_offline_notified_at AS webhook, agent_offline_wa_notified_at AS wa FROM public.organizations WHERE id = $1`,
          [t.orgId],
        )
      ).rows[0];
      expect(row.webhook).toBeNull();
      expect(row.wa).not.toBeNull();
    });
  });

  describe("reintentos y fallos", () => {
    const fail = (error: string, permanent = false, retryAfterSeconds?: number): SendResult => ({
      ok: false,
      permanent,
      error,
      ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
    });
    const setup = async () => {
      await enable();
      await addStaff();
      await newOrder();
    };
    const dueNow = () =>
      pool.query(
        `UPDATE public.notification_outbox SET next_attempt_at = now() WHERE org_id = $1`,
        [t.orgId],
      );

    it("un fallo transitorio se reintenta con espera creciente y al final sale", async () => {
      await setup();
      notifier.script = [fail("WhatsApp respondió 503"), fail("WhatsApp respondió 503")];
      await service.run({ orgId: t.orgId });
      let [row] = await outbox();
      expect(row).toMatchObject({
        status: "pending",
        attempts: 1,
        last_error: "WhatsApp respondió 503",
      });
      const wait1 = (
        await pool.query(
          `SELECT extract(epoch FROM next_attempt_at - now())::int AS s FROM public.notification_outbox WHERE org_id = $1`,
          [t.orgId],
        )
      ).rows[0].s;
      expect(wait1).toBeGreaterThan(20);
      expect(wait1).toBeLessThanOrEqual(30);
      // Todavía no toca: no se reenvía.
      await service.run({ orgId: t.orgId });
      expect(notifier.sent).toHaveLength(1);
      await dueNow();
      await service.run({ orgId: t.orgId });
      [row] = await outbox();
      expect(row).toMatchObject({ status: "pending", attempts: 2 });
      const wait2 = (
        await pool.query(
          `SELECT extract(epoch FROM next_attempt_at - now())::int AS s FROM public.notification_outbox WHERE org_id = $1`,
          [t.orgId],
        )
      ).rows[0].s;
      expect(wait2).toBeGreaterThan(50);
      await dueNow();
      await service.run({ orgId: t.orgId });
      [row] = await outbox();
      expect(row).toMatchObject({ status: "sent", attempts: 3, last_error: null });
      expect(notifier.sent).toHaveLength(3);
    });

    it("al agotar los intentos queda fallido y no se vuelve a intentar", async () => {
      await setup();
      notifier.script = [fail("a"), fail("b"), fail("c"), fail("d")];
      for (let i = 0; i < 4; i++) {
        await dueNow();
        await service.run({ orgId: t.orgId });
      }
      const [row] = await outbox();
      expect(row).toMatchObject({ status: "failed", attempts: 3, last_error: "c" });
      expect(notifier.sent).toHaveLength(3);
    });

    it("un error permanente falla de inmediato, y el panel puede reencolarlo", async () => {
      await setup();
      notifier.script = [
        fail("WhatsApp respondió 400 (código 132001): plantilla inexistente", true),
      ];
      await service.run({ orgId: t.orgId });
      let [row] = await outbox();
      expect(row).toMatchObject({ status: "failed", attempts: 1 });
      expect(row.last_error).toContain("132001");
      await service.run({ orgId: t.orgId });
      expect(notifier.sent).toHaveLength(1);
      const admin = await createStaffUser(pool, t.orgId, "admin");
      users.push(admin);
      const id = (
        await pool.query(`SELECT id FROM public.notification_outbox WHERE org_id = $1`, [t.orgId])
      ).rows[0].id;
      await db.withUser(admin, (c) => c.query(`SELECT public.retry_notification($1)`, [id]));
      await service.run({ orgId: t.orgId });
      [row] = await outbox();
      expect(row).toMatchObject({ status: "sent", attempts: 1 });
    });

    it("respeta la espera que pide el proveedor", async () => {
      await setup();
      notifier.script = [fail("límite", false, 600)];
      await service.run({ orgId: t.orgId });
      const wait = (
        await pool.query(
          `SELECT extract(epoch FROM next_attempt_at - now())::int AS s FROM public.notification_outbox WHERE org_id = $1`,
          [t.orgId],
        )
      ).rows[0].s;
      expect(wait).toBeGreaterThan(590);
    });

    it("sin credenciales no se reclama nada: los avisos esperan, y caducan si tardan demasiado", async () => {
      await setup();
      notifier.configured = false;
      expect(await service.run({ orgId: t.orgId })).toMatchObject({ queued: 1, sent: 0 });
      expect(notifier.sent).toEqual([]);
      expect((await outbox())[0]).toMatchObject({ status: "pending", attempts: 0 });
      // Se configura a tiempo: sale.
      notifier.configured = true;
      await service.run({ orgId: t.orgId });
      expect((await outbox())[0]!.status).toBe("sent");

      // Otro aviso que caduca antes de poder salir.
      await newOrder();
      notifier.configured = false;
      await service.run({ orgId: t.orgId });
      await pool.query(
        `UPDATE public.notification_outbox SET expires_at = now() - interval '1 minute' WHERE org_id = $1 AND status = 'pending'`,
        [t.orgId],
      );
      notifier.configured = true;
      const r = await service.run({ orgId: t.orgId });
      expect(r.expired).toBe(1);
      expect((await outbox()).map((o) => o.status).sort()).toEqual(["expired", "sent"]);
      expect(notifier.sent).toHaveLength(1);
    });

    it("el consentimiento se vuelve a mirar al enviar: retirado o borrado mientras esperaba, no sale", async () => {
      await enable();
      const staff = (await addStaff()).rows[0].id as string;
      const buyer = (await addBuyer()).rows[0].id as string;
      await newOrder();
      notifier.configured = false;
      await service.run({ orgId: t.orgId }); // queda en la cola
      expect(await outbox()).toHaveLength(2);
      await pool.query(
        `UPDATE public.notification_recipients SET revoked_at = now() WHERE id = $1`,
        [buyer],
      );
      await pool.query(`DELETE FROM public.notification_recipients WHERE id = $1`, [staff]);
      notifier.configured = true;
      const r = await service.run({ orgId: t.orgId });
      expect(r).toMatchObject({ sent: 0, skipped: 2 });
      expect(notifier.sent).toEqual([]);
      const rows = await outbox();
      expect(rows.map((o) => o.status)).toEqual(["skipped", "skipped"]);
      expect(rows.map((o) => o.last_error).sort()).toEqual([
        "El destinatario retiró su consentimiento",
        "El destinatario ya no existe",
      ]);
    });

    it("un envío que quedó «sending» de una API caída vuelve a la cola", async () => {
      await setup();
      notifier.configured = false;
      await service.run({ orgId: t.orgId });
      // El trigger set_updated_at pisaría la fecha: se desactivan los triggers solo para preparar la prueba.
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        await c.query("SET LOCAL session_replication_role = replica");
        await c.query(
          `UPDATE public.notification_outbox SET status = 'sending', updated_at = now() - interval '10 minutes' WHERE org_id = $1`,
          [t.orgId],
        );
        await c.query("COMMIT");
      } finally {
        c.release();
      }
      notifier.configured = true;
      await service.run({ orgId: t.orgId });
      expect(notifier.sent).toHaveLength(1);
      expect((await outbox())[0]!.status).toBe("sent");
    });
  });

  describe("un mismo evento no se duplica aunque se repita la señal", () => {
    it("insertar dos veces el mismo hecho genera un solo evento y un solo envío", async () => {
      await enable();
      await addStaff();
      const order = await newOrder();
      await pool.query(
        `INSERT INTO public.notification_events (org_id, type, ref, payload) VALUES ($1, 'order_received', $2, '{}') ON CONFLICT DO NOTHING`,
        [t.orgId, order],
      );
      await service.run({ orgId: t.orgId });
      expect(notifier.sent).toHaveLength(1);
    });
  });

  describe("GET /v1/orgs/:orgId/notifications/status", () => {
    let app: INestApplication;
    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
      app = moduleRef.createNestApplication({ bodyParser: false });
      configureApp(app);
      await app.init();
    });
    afterAll(() => app.close());

    it("el personal ve el estado del proveedor sin secretos; el comprador y quien no es miembro, 404", async () => {
      const staff = await createStaffUser(pool, t.orgId, "staff");
      users.push(staff);
      const ok = await request(app.getHttpServer())
        .get(`/v1/orgs/${t.orgId}/notifications/status`)
        .set("authorization", `Bearer ${userToken(staff)}`)
        .expect(200);
      expect(ok.body).toEqual({
        channel: "whatsapp_cloud",
        configured: false,
        host: "graph.facebook.com",
      });
      expect(JSON.stringify(ok.body)).not.toMatch(/token/i);
      await request(app.getHttpServer())
        .get(`/v1/orgs/${t.orgId}/notifications/status`)
        .set("authorization", `Bearer ${userToken(customer.userId)}`)
        .expect(404);
      await request(app.getHttpServer())
        .get(`/v1/orgs/${t.orgId}/notifications/status`)
        .expect(401);
      await request(app.getHttpServer())
        .get(`/v1/orgs/not-a-uuid/notifications/status`)
        .set("authorization", `Bearer ${userToken(staff)}`)
        .expect(400);
    });
  });
});
