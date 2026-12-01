import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { ContactsService } from "../src/whatsapp-bot/contacts.service";
import { DatabaseService } from "../src/database/database.module";
import { cleanup, config, createCustomerUser, createTenant, newPool } from "./helpers";

let seq = 0;
/** Teléfonos E.164 únicos por prueba. */
const phone = () => `+5841${String(Date.now()).slice(-6)}${String(++seq).padStart(2, "0")}`;

describe("vínculo teléfono -> cliente (Postgres real)", () => {
  let pool: Pool;
  let service: ContactsService;
  const orgs: string[] = [];
  const users: string[] = [];

  beforeAll(() => {
    pool = newPool();
    // Mismo servicio que usa la API, contra la misma base (sin levantar HTTP).
    service = new ContactsService({ pool } as unknown as DatabaseService);
    void config;
  });

  afterAll(async () => {
    await cleanup(pool, orgs, users);
    await pool.end();
  });

  async function store(opts: { allowConsumers?: boolean; genericActive?: boolean } = {}) {
    const t = await createTenant(pool);
    orgs.push(t.orgId);
    // Cliente genérico «consumidor final» que llega del ERP.
    const genericId = randomUUID();
    await pool.query(
      `INSERT INTO public.b2b_customers (id, org_id, erp_customer_code, tax_id, business_name, credit_limit_usd, is_active)
       VALUES ($1, $2, 'CONSUMIDOR', 'V-0', 'Consumidor final', 0, $3)`,
      [genericId, t.orgId, opts.genericActive ?? true],
    );
    if (opts.allowConsumers !== undefined) {
      await pool.query(
        `INSERT INTO public.whatsapp_settings (org_id, allow_consumers, consumer_customer_id) VALUES ($1, $2, $3)`,
        [t.orgId, opts.allowConsumers, genericId],
      );
    }
    return { ...t, genericId };
  }

  /** Comprador B2B con su teléfono registrado y consentimiento. */
  async function buyer(
    orgId: string,
    p: string,
    opts: { revoked?: boolean; isActive?: boolean } = {},
  ) {
    const c = await createCustomerUser(pool, orgId, { creditLimit: 500, isActive: opts.isActive });
    users.push(c.userId);
    await pool.query(
      `INSERT INTO public.notification_recipients
         (org_id, kind, user_id, customer_id, phone, consent_source, revoked_at)
       VALUES ($1, 'customer', $2, $3, $4, 'customer_web', $5)`,
      [orgId, c.userId, c.customerId, p, opts.revoked ? new Date() : null],
    );
    return c;
  }

  describe("resolve", () => {
    it("un comprador B2B registrado con consentimiento se vincula a su cliente", async () => {
      const s = await store();
      const p = phone();
      const c = await buyer(s.orgId, p);
      const r = await service.resolve(s.orgId, p);
      expect(r.store).toEqual({ name: expect.stringContaining("Test"), slug: s.slug });
      expect(r.contact).toMatchObject({
        kind: "customer",
        customerId: c.customerId,
        customerCode: c.customerCode,
        userId: c.userId,
      });
    });

    it("un consentimiento revocado ya no cuenta: es un desconocido", async () => {
      const s = await store();
      const p = phone();
      await buyer(s.orgId, p, { revoked: true });
      expect((await service.resolve(s.orgId, p)).contact).toEqual({
        kind: "unknown",
        canRegister: false,
      });
    });

    it("un número desconocido no crea nada", async () => {
      const s = await store({ allowConsumers: true });
      const p = phone();
      expect((await service.resolve(s.orgId, p)).contact).toEqual({
        kind: "unknown",
        canRegister: true,
      });
      for (const t of ["whatsapp_consumers", "notification_recipients"]) {
        const n = await pool.query(`SELECT count(*)::int AS n FROM public.${t} WHERE org_id = $1`, [
          s.orgId,
        ]);
        expect(n.rows[0].n).toBe(0);
      }
    });

    it("por defecto una tienda NO vende a público general", async () => {
      const s = await store(); // sin fila de ajustes
      expect((await service.resolve(s.orgId, phone())).contact).toEqual({
        kind: "unknown",
        canRegister: false,
      });
      const off = await store({ allowConsumers: false });
      expect((await service.resolve(off.orgId, phone())).contact).toEqual({
        kind: "unknown",
        canRegister: false,
      });
    });

    it("si el cliente genérico está inactivo en el ERP no se puede registrar a nadie", async () => {
      const s = await store({ allowConsumers: true, genericActive: false });
      expect((await service.resolve(s.orgId, phone())).contact).toEqual({
        kind: "unknown",
        canRegister: false,
      });
    });

    it("un comprador con el cliente inactivo queda bloqueado, no como desconocido", async () => {
      const s = await store();
      const p = phone();
      await buyer(s.orgId, p, { isActive: false });
      expect((await service.resolve(s.orgId, p)).contact).toEqual({
        kind: "blocked",
        reason: "inactive_customer",
      });
    });

    it("el mismo teléfono en dos clientes de la tienda es ambiguo: no se adivina", async () => {
      const s = await store();
      const p = phone();
      await buyer(s.orgId, p);
      await buyer(s.orgId, p);
      expect((await service.resolve(s.orgId, p)).contact).toEqual({
        kind: "blocked",
        reason: "ambiguous_phone",
      });
    });

    it("aislamiento: un teléfono registrado en la tienda A es desconocido en la tienda B", async () => {
      const a = await store();
      const b = await store({ allowConsumers: true });
      const p = phone();
      await buyer(a.orgId, p);
      expect((await service.resolve(a.orgId, p)).contact.kind).toBe("customer");
      expect((await service.resolve(b.orgId, p)).contact).toEqual({
        kind: "unknown",
        canRegister: true,
      });
    });

    it("el teléfono del personal (kind = staff) no es un comprador", async () => {
      const s = await store();
      const p = phone();
      await pool.query(
        `INSERT INTO public.notification_recipients (org_id, kind, phone, consent_source)
         VALUES ($1, 'staff', $2, 'admin')`,
        [s.orgId, p],
      );
      expect((await service.resolve(s.orgId, p)).contact.kind).toBe("unknown");
    });
  });

  describe("registerConsumer", () => {
    it("da de alta a un desconocido y desde entonces es consumidor final del cliente genérico", async () => {
      const s = await store({ allowConsumers: true });
      const p = phone();
      const r = await service.registerConsumer(s.orgId, p, "  ana   pérez ");
      expect(r).toMatchObject({
        ok: true,
        created: true,
        customerId: s.genericId,
        name: "ana pérez",
      });
      expect((await service.resolve(s.orgId, p)).contact).toMatchObject({
        kind: "consumer",
        customerId: s.genericId,
        name: "ana pérez",
      });
    });

    it("es idempotente: escribir el nombre otra vez no crea otra persona ni cambia el nombre", async () => {
      const s = await store({ allowConsumers: true });
      const p = phone();
      const first = await service.registerConsumer(s.orgId, p, "Ana Pérez");
      const again = await service.registerConsumer(s.orgId, p, "Otro Nombre");
      expect(again).toMatchObject({ ok: true, created: false, name: "Ana Pérez" });
      expect(again.ok && first.ok && again.consumerId === first.consumerId).toBe(true);
      const n = await pool.query(
        `SELECT count(*)::int AS n FROM public.whatsapp_consumers WHERE org_id = $1`,
        [s.orgId],
      );
      expect(n.rows[0].n).toBe(1);
    });

    it("10 altas simultáneas del mismo teléfono dejan una sola fila", async () => {
      const s = await store({ allowConsumers: true });
      const p = phone();
      const results = await Promise.all(
        Array.from({ length: 10 }, () => service.registerConsumer(s.orgId, p, "Ana Pérez")),
      );
      expect(results.every((r) => r.ok)).toBe(true);
      expect(results.filter((r) => r.ok && r.created)).toHaveLength(1);
      const n = await pool.query(
        `SELECT count(*)::int AS n FROM public.whatsapp_consumers WHERE org_id = $1`,
        [s.orgId],
      );
      expect(n.rows[0].n).toBe(1);
    });

    it("un nombre inválido no crea nada", async () => {
      const s = await store({ allowConsumers: true });
      for (const bad of ["", "A", "1234", "<b>Ana</b>", "x".repeat(61)]) {
        expect(await service.registerConsumer(s.orgId, phone(), bad)).toEqual({
          ok: false,
          reason: "invalid_name",
        });
      }
      const n = await pool.query(
        `SELECT count(*)::int AS n FROM public.whatsapp_consumers WHERE org_id = $1`,
        [s.orgId],
      );
      expect(n.rows[0].n).toBe(0);
    });

    it("si la tienda no lo permite (o no configuró el cliente genérico), no se da de alta", async () => {
      const off = await store({ allowConsumers: false });
      const none = await store();
      const inactive = await store({ allowConsumers: true, genericActive: false });
      for (const s of [off, none, inactive]) {
        expect(await service.registerConsumer(s.orgId, phone(), "Ana Pérez")).toEqual({
          ok: false,
          reason: "not_allowed",
        });
      }
    });

    it("un comprador B2B no puede pasar a consumidor final por el chat", async () => {
      const s = await store({ allowConsumers: true });
      const p = phone();
      await buyer(s.orgId, p);
      expect(await service.registerConsumer(s.orgId, p, "Ana Pérez")).toEqual({
        ok: false,
        reason: "already_customer",
      });
    });

    it("si la tienda deja de vender a público general, sus consumidores quedan bloqueados (no borrados)", async () => {
      const s = await store({ allowConsumers: true });
      const p = phone();
      await service.registerConsumer(s.orgId, p, "Ana Pérez");
      await pool.query(
        `UPDATE public.whatsapp_settings SET allow_consumers = false WHERE org_id = $1`,
        [s.orgId],
      );
      expect((await service.resolve(s.orgId, p)).contact).toEqual({
        kind: "blocked",
        reason: "consumers_disabled",
      });
    });

    it("si cambia el cliente genérico, los consumidores antiguos usan el nuevo", async () => {
      const s = await store({ allowConsumers: true });
      const p = phone();
      await service.registerConsumer(s.orgId, p, "Ana Pérez");
      const newGeneric = randomUUID();
      await pool.query(
        `INSERT INTO public.b2b_customers (id, org_id, erp_customer_code, tax_id, business_name)
         VALUES ($1, $2, 'MOSTRADOR', 'V-1', 'Mostrador')`,
        [newGeneric, s.orgId],
      );
      await pool.query(
        `UPDATE public.whatsapp_settings SET consumer_customer_id = $2 WHERE org_id = $1`,
        [s.orgId, newGeneric],
      );
      expect((await service.resolve(s.orgId, p)).contact).toMatchObject({
        kind: "consumer",
        customerId: newGeneric,
      });
    });

    it("un consumidor nunca recibe avisos proactivos: no entra en notification_recipients", async () => {
      const s = await store({ allowConsumers: true });
      await service.registerConsumer(s.orgId, phone(), "Ana Pérez");
      const n = await pool.query(
        `SELECT count(*)::int AS n FROM public.notification_recipients WHERE org_id = $1`,
        [s.orgId],
      );
      expect(n.rows[0].n).toBe(0);
    });
  });
});
