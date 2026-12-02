import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { Pool } from "pg";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/setup";
import {
  cleanup,
  createCustomerUser,
  createStaffUser,
  createTenant,
  newPool,
  userToken,
  type TestCustomer,
  type TestTenant,
} from "./helpers";

describe("pedidos del vendedor a nombre de un cliente (Postgres real)", () => {
  let app: INestApplication;
  let pool: Pool;
  let a: TestTenant;
  let b: TestTenant;
  let staff: string;
  let admin: string;
  let owner: string;
  let adminB: string;
  let buyer: TestCustomer;
  let saint: string; // cliente de Saint con lista mayorista
  let mayor: string;
  const orgs: string[] = [];
  const users: string[] = [];

  beforeAll(async () => {
    pool = newPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false });
    configureApp(app);
    await app.init();
  });

  const customer = async (
    orgId: string,
    code: string,
    taxId: string,
    name: string,
    opts: { list?: string | null; active?: boolean; limit?: number; debt?: number } = {},
  ) => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO public.b2b_customers
         (id, org_id, erp_customer_code, tax_id, business_name, credit_limit_usd, current_debt_usd, price_list_id, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        id,
        orgId,
        code,
        taxId,
        name,
        opts.limit ?? 0,
        opts.debt ?? 0,
        opts.list ?? null,
        opts.active ?? true,
      ],
    );
    return id;
  };

  beforeEach(async () => {
    a = await createTenant(pool);
    b = await createTenant(pool);
    orgs.push(a.orgId, b.orgId);
    await pool.query("UPDATE public.organizations SET exchange_rate_bs = 40 WHERE id = $1", [
      a.orgId,
    ]);
    mayor = (
      await pool.query<{ id: string }>(
        "INSERT INTO public.price_lists (org_id, code, name) VALUES ($1, 'MAYOR', 'Mayorista') RETURNING id",
        [a.orgId],
      )
    ).rows[0]!.id;
    for (const org of [a.orgId, b.orgId]) {
      await pool.query(
        `INSERT INTO public.products (org_id, erp_sku, name, price_usd, stock, sync_hash)
         VALUES ($1, 'P1', 'Harina', 10, 50, 'h'), ($1, 'P2', 'Aceite', 5, 50, 'h')`,
        [org],
      );
    }
    await pool.query(
      `INSERT INTO public.product_prices (org_id, product_id, price_list_id, price_usd)
       SELECT org_id, id, $2, 8 FROM public.products WHERE org_id = $1 AND erp_sku = 'P1'`,
      [a.orgId, mayor],
    );
    // Cliente con crédito agotado: el pedido del vendedor igual debe entrar.
    saint = await customer(a.orgId, "C-SAINT", "J-30.555.444-1", "Distribuidora Ñandú C.A.", {
      list: mayor,
      limit: 100,
      debt: 100,
    });
    await customer(a.orgId, "C-PERSONA", "V-12.345.678", "María Pérez");
    await customer(a.orgId, "C-BAJA", "V-99.999.999", "Cliente de baja", { active: false });
    await customer(b.orgId, "C-OTRA", "V-12.345.678", "Persona de otra tienda");
    staff = await createStaffUser(pool, a.orgId, "staff");
    admin = await createStaffUser(pool, a.orgId, "admin");
    owner = await createStaffUser(pool, a.orgId, "owner");
    adminB = await createStaffUser(pool, b.orgId, "admin");
    buyer = await createCustomerUser(pool, a.orgId, { creditLimit: 100 });
    users.push(staff, admin, owner, adminB, buyer.userId);
  });

  afterAll(async () => {
    await cleanup(pool, orgs, users);
    await app.close();
    await pool.end();
  });

  const http = () => request(app.getHttpServer());
  const as = (userId: string | null) =>
    userId ? { Authorization: `Bearer ${userToken(userId)}` } : {};
  const search = (q: string, userId: string | null = staff, orgId = a.orgId) =>
    http().get(`/v1/orgs/${orgId}/staff-orders/customers`).query({ q }).set(as(userId));
  const quote = (body: unknown, userId: string | null = staff, orgId = a.orgId) =>
    http()
      .post(`/v1/orgs/${orgId}/staff-orders/quote`)
      .set(as(userId))
      .send(body as object);
  const place = (body: unknown, userId: string | null = staff, orgId = a.orgId) =>
    http()
      .post(`/v1/orgs/${orgId}/staff-orders`)
      .set(as(userId))
      .send(body as object);
  const order = (over: Record<string, unknown> = {}) => ({
    customerId: saint,
    items: [{ sku: "P1", quantity: 2 }],
    idempotencyKey: randomUUID(),
    ...over,
  });
  const dbOrders = async (orgId = a.orgId) =>
    (
      await pool.query("SELECT * FROM public.web_orders WHERE org_id = $1 ORDER BY created_at", [
        orgId,
      ])
    ).rows;

  describe("buscar clientes", () => {
    it.each([
      ["12345678", ["C-PERSONA"]],
      ["V-12.345.678", ["C-PERSONA"]],
      ["v12345678", ["C-PERSONA"]],
      ["j-30.555.444-1", ["C-SAINT"]],
      ["305554441", ["C-SAINT"]],
      ["ñandú", ["C-SAINT"]],
      ["nandu", ["C-SAINT"]],
      ["c-persona", ["C-PERSONA"]],
      ["maría pérez", ["C-PERSONA"]],
    ])("%s → %j", async (q, codes) => {
      const res = await search(q);
      expect(res.status).toBe(200);
      expect(res.body.customers.map((c: { code: string }) => c.code)).toEqual(codes);
    });

    it("no devuelve inactivos ni clientes de otra tienda, y el personal de otra tienda recibe 404", async () => {
      expect((await search("99999999")).body.customers).toEqual([]);
      expect((await search("otra tienda")).body.customers).toEqual([]);
      expect((await search("12345678", adminB, a.orgId)).status).toBe(404);
    });

    it("devuelve el cliente con su cédula, y a lo más 10", async () => {
      const found = (await search("c-saint")).body.customers[0];
      expect(found).toEqual({
        id: saint,
        code: "C-SAINT",
        name: "Distribuidora Ñandú C.A.",
        tax_id: "J-30.555.444-1",
      });
      for (let i = 0; i < 14; i++)
        await customer(a.orgId, `X-${i}`, `V-5000000${i}`, `Ferretería ${i}`);
      expect((await search("ferreteria")).body.customers).toHaveLength(10);
    });

    it("los comodines de LIKE no abren todo, y menos de 2 caracteres es 400", async () => {
      expect((await search("%%")).body.customers).toEqual([]);
      expect((await search("a")).status).toBe(400);
      expect((await search("")).status).toBe(400);
    });

    it("sin token 401; un comprador 403", async () => {
      expect((await search("maria", null)).status).toBe(401);
      expect((await search("maria", buyer.userId)).status).toBe(403);
    });
  });

  describe("cotizar", () => {
    it("usa la lista de precios DEL CLIENTE y marca lo que no existe", async () => {
      const res = await quote({
        customerId: saint,
        items: [
          { sku: "P1", quantity: 3 },
          { sku: "NOPE", quantity: 1 },
        ],
      });
      expect(res.status).toBe(200);
      expect(res.body.items).toEqual([
        { sku: "P1", name: "Harina", quantity: 3, unit_price_usd: 8, line_total_usd: 24 },
      ]);
      expect(res.body).toMatchObject({
        unavailable: ["NOPE"],
        total_usd: 24,
        total_bs: 960,
        rate_bs: 40,
      });
      expect(await dbOrders()).toHaveLength(0);
    });

    it("404 con un cliente de otra tienda o inactivo", async () => {
      const other = (
        await pool.query<{ id: string }>("SELECT id FROM public.b2b_customers WHERE org_id = $1", [
          b.orgId,
        ])
      ).rows[0]!.id;
      expect((await quote({ customerId: other, items: [{ sku: "P1", quantity: 1 }] })).status).toBe(
        404,
      );
      const baja = (
        await pool.query<{ id: string }>(
          "SELECT id FROM public.b2b_customers WHERE org_id = $1 AND erp_customer_code = 'C-BAJA'",
          [a.orgId],
        )
      ).rows[0]!.id;
      expect((await quote({ customerId: baja, items: [{ sku: "P1", quantity: 1 }] })).status).toBe(
        404,
      );
    });
  });

  describe("crear el pedido", () => {
    it.each([
      ["staff", () => staff],
      ["admin", () => admin],
      ["owner", () => owner],
    ])(
      "%s toma el pedido: va al cliente, con su lista, sin crédito, anotado quién",
      async (_role, who) => {
        const res = await place(order({ note: "Lo retira el chofer" }), who());
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({
          customer_name: "Distribuidora Ñandú C.A.",
          total_usd: 16,
          total_bs: 640,
          rate_bs: 40,
          duplicate: false,
          items: [
            { sku: "P1", name: "Harina", quantity: 2, unit_price_usd: 8, line_total_usd: 16 },
          ],
        });
        expect(res.body.reference).toMatch(/^[0-9A-F]{8}$/);
        const [row] = await dbOrders();
        expect(row).toMatchObject({
          customer_id: saint,
          channel: "staff",
          created_by: who(),
          status: "pending_sync",
          pay_at_store: true,
          notes: "Pedido tomado por el vendedor · Lo retira el chofer",
        });
        // El cliente tenía el crédito agotado ($100 de $100) y el pedido entró igual.
        expect(Number(row.total_usd)).toBe(16);
      },
    );

    it("el agente lo ve como borrador del cliente de Saint y se avisa a la tienda", async () => {
      await pool.query(
        "INSERT INTO public.notification_settings (org_id, enabled) VALUES ($1, true) ON CONFLICT (org_id) DO UPDATE SET enabled = true",
        [a.orgId],
      );
      await place(order());
      const res = await http().get("/v1/orders/pending").set("x-api-key", a.apiKey);
      expect(res.body.orders).toHaveLength(1);
      expect(res.body.orders[0]).toMatchObject({
        customer_code: "C-SAINT",
        status: "pending_sync",
      });
      const events = await pool.query(
        "SELECT type FROM public.notification_events WHERE org_id = $1",
        [a.orgId],
      );
      expect(events.rows.map((r) => r.type)).toEqual(["order_received"]);
    });

    it("reintentar con la misma clave devuelve el mismo pedido; la clave de otro cliente se rechaza", async () => {
      const payload = order();
      const first = await place(payload);
      const again = await place(payload);
      expect(again.status).toBe(201);
      expect(again.body.reference).toBe(first.body.reference);
      expect([first.body.duplicate, again.body.duplicate]).toEqual([false, true]);
      expect(await dbOrders()).toHaveLength(1);

      const personaId = (
        await pool.query<{ id: string }>(
          "SELECT id FROM public.b2b_customers WHERE org_id = $1 AND erp_customer_code = 'C-PERSONA'",
          [a.orgId],
        )
      ).rows[0]!.id;
      const stolen = await place({ ...payload, customerId: personaId });
      expect(stolen.status).toBe(422);
      expect(await dbOrders()).toHaveLength(1);
    });

    it("diez envíos simultáneos con la misma clave crean un solo pedido", async () => {
      const payload = order();
      const results = await Promise.all(Array.from({ length: 10 }, () => place(payload)));
      expect(results.every((r) => r.status === 201)).toBe(true);
      expect(new Set(results.map((r) => r.body.reference)).size).toBe(1);
      expect(await dbOrders()).toHaveLength(1);
    });

    it("rechaza: SKU inexistente (422), repetido (422), cliente de otra tienda o inactivo (404), cuerpo con campos de más (400)", async () => {
      expect((await place(order({ items: [{ sku: "NOPE", quantity: 1 }] }))).status).toBe(422);
      expect(
        (
          await place(
            order({
              items: [
                { sku: "P1", quantity: 1 },
                { sku: "P1", quantity: 1 },
              ],
            }),
          )
        ).status,
      ).toBe(422);
      const other = (
        await pool.query<{ id: string }>("SELECT id FROM public.b2b_customers WHERE org_id = $1", [
          b.orgId,
        ])
      ).rows[0]!.id;
      expect((await place(order({ customerId: other }))).status).toBe(404);
      expect((await place(order({ total_usd: 1 }))).status).toBe(400);
      expect((await place(order({ items: [] }))).status).toBe(400);
      expect((await place(order({ idempotencyKey: "uno" }))).status).toBe(400);
      expect(await dbOrders()).toHaveLength(0);
    });

    it("un comprador no puede (403), ni quien no es de la tienda (404), ni sin sesión (401)", async () => {
      expect((await place(order(), buyer.userId)).status).toBe(403);
      expect((await place(order(), adminB)).status).toBe(404);
      expect((await place(order(), null)).status).toBe(401);
      expect(await dbOrders()).toHaveLength(0);
    });
  });

  it("un pedido público también avisa a la tienda (mismo evento que los demás canales)", async () => {
    const generic = await customer(a.orgId, "CF", "J-000000000", "CONSUMIDOR FINAL");
    await pool.query(
      "INSERT INTO public.public_order_settings (org_id, enabled, customer_id) VALUES ($1, true, $2)",
      [a.orgId, generic],
    );
    await pool.query(
      "INSERT INTO public.notification_settings (org_id, enabled) VALUES ($1, true) ON CONFLICT (org_id) DO UPDATE SET enabled = true",
      [a.orgId],
    );
    const res = await http()
      .post(`/v1/public/orgs/${a.slug}/orders`)
      .send({
        document: "V-77.000.111",
        firstName: "Ana",
        lastName: "Gil",
        phone: "0412-0001122",
        items: [{ sku: "P1", quantity: 1 }],
        idempotencyKey: randomUUID(),
      });
    expect(res.status).toBe(201);
    const events = await pool.query(
      "SELECT type FROM public.notification_events WHERE org_id = $1",
      [a.orgId],
    );
    expect(events.rows.map((r) => r.type)).toEqual(["order_received"]);
  });
});
