import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { Pool } from "pg";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/setup";
import { cleanup, createTenant, newPool, type TestTenant } from "./helpers";

interface Seed {
  tenant: TestTenant;
  /** Cliente genérico («consumidor final») con la lista PÚBLICA. */
  generic: string;
  publicList: string;
  /** Cliente de Saint con su propia lista (más barata) y su cédula guardada con formato libre. */
  saint: string;
  saintList: string;
}

const body = (over: Record<string, unknown> = {}) => ({
  document: "V-12.345.678",
  firstName: "María",
  lastName: "Pérez",
  phone: "0412-1234567",
  items: [{ sku: "P1", quantity: 2 }],
  idempotencyKey: randomUUID(),
  ...over,
});

describe("pedidos públicos: catálogo y pedido sin cuenta (Postgres real)", () => {
  let app: INestApplication;
  let pool: Pool;
  let s: Seed;
  let other: TestTenant;
  const orgs: string[] = [];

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
    opts: { priceListId?: string | null; active?: boolean; name?: string } = {},
  ) => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO public.b2b_customers
         (id, org_id, erp_customer_code, tax_id, business_name, credit_limit_usd, current_debt_usd, price_list_id, is_active)
       VALUES ($1, $2, $3, $4, $5, 0, 500, $6, $7)`,
      [
        id,
        orgId,
        code,
        taxId,
        opts.name ?? `Razón ${code}`,
        opts.priceListId ?? null,
        opts.active ?? true,
      ],
    );
    return id;
  };

  const product = (
    orgId: string,
    sku: string,
    price: number,
    extra: { cat?: string; stock?: number; active?: boolean; name?: string } = {},
  ) =>
    pool.query(
      `INSERT INTO public.products (org_id, erp_sku, name, category, price_usd, stock, sync_hash, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, 'h', $7)`,
      [
        orgId,
        sku,
        extra.name ?? `Producto ${sku}`,
        extra.cat ?? null,
        price,
        extra.stock ?? 50,
        extra.active ?? true,
      ],
    );

  beforeEach(async () => {
    const tenant = await createTenant(pool);
    other = await createTenant(pool);
    orgs.push(tenant.orgId, other.orgId);
    await pool.query("UPDATE public.organizations SET exchange_rate_bs = 40 WHERE id = $1", [
      tenant.orgId,
    ]);

    const lists = async (code: string, name: string) =>
      (
        await pool.query<{ id: string }>(
          "INSERT INTO public.price_lists (org_id, code, name) VALUES ($1, $2, $3) RETURNING id",
          [tenant.orgId, code, name],
        )
      ).rows[0]!.id;
    const publicList = await lists("PUBLICO", "Público");
    const saintList = await lists("MAYOR", "Mayorista");

    await product(tenant.orgId, "P1", 10, { cat: "Víveres", name: "Harina de maíz" });
    await product(tenant.orgId, "P2", 25.5, {
      cat: "Víveres",
      name: "Aceite de girasol",
      stock: 0,
    });
    await product(tenant.orgId, "P3", 5, { cat: "Licores", active: false, name: "Ron inactivo" });
    await product(tenant.orgId, "LIST", 10, { cat: "Limpieza", name: "Jabón" });
    await product(other.orgId, "AJENO", 1, { name: "De otra tienda" });
    // LIST: precio público 9 y mayorista 6; el comprador de Saint NO debe pagar 6 por la web pública.
    for (const [list, price] of [
      [publicList, 9],
      [saintList, 6],
    ] as const) {
      await pool.query(
        `INSERT INTO public.product_prices (org_id, product_id, price_list_id, price_usd)
         SELECT $1, id, $2, $3 FROM public.products WHERE org_id = $1 AND erp_sku = 'LIST'`,
        [tenant.orgId, list, price],
      );
    }

    const generic = await customer(tenant.orgId, "CF", "J-000000000", {
      priceListId: publicList,
      name: "CONSUMIDOR FINAL",
    });
    const saint = await customer(tenant.orgId, "C-SAINT", "V-12.345.678", {
      priceListId: saintList,
      name: "Distribuidora Secreta C.A.",
    });
    await pool.query(
      "INSERT INTO public.public_order_settings (org_id, enabled, customer_id, help_phone) VALUES ($1, true, $2, '+582869999999')",
      [tenant.orgId, generic],
    );
    s = { tenant, generic, publicList, saint, saintList };
  });

  afterAll(async () => {
    await cleanup(pool, orgs);
    await app.close();
    await pool.end();
  });

  const http = () => request(app.getHttpServer());
  const catalog = (slug = s.tenant.slug, q = "") =>
    http().get(`/v1/public/orgs/${slug}/catalog${q}`);
  const place = (payload: unknown, slug = s.tenant.slug) =>
    http()
      .post(`/v1/public/orgs/${slug}/orders`)
      .send(payload as object);
  const dbOrders = async () =>
    (
      await pool.query("SELECT * FROM public.web_orders WHERE org_id = $1 ORDER BY created_at", [
        s.tenant.orgId,
      ])
    ).rows;

  describe("quién puede usarlo", () => {
    it("tienda inexistente, apagada, inactiva o con slug raro: el mismo 404", async () => {
      const results = [];
      results.push((await catalog("no-existe")).status);
      results.push((await catalog("Mal Slug!")).status);
      results.push((await place(body(), "no-existe")).status);
      results.push((await catalog(other.slug)).status); // existe pero nunca activó pedidos públicos
      await pool.query(
        "UPDATE public.public_order_settings SET enabled = false, customer_id = NULL WHERE org_id = $1",
        [s.tenant.orgId],
      );
      results.push((await catalog()).status);
      results.push((await place(body())).status);
      await pool.query(
        "UPDATE public.public_order_settings SET customer_id = $2, enabled = true WHERE org_id = $1",
        [s.tenant.orgId, s.generic],
      );
      await pool.query("UPDATE public.organizations SET is_active = false WHERE id = $1", [
        s.tenant.orgId,
      ]);
      results.push((await catalog()).status);
      expect(results).toEqual([404, 404, 404, 404, 404, 404, 404]);
      expect(await dbOrders()).toHaveLength(0);
    });

    it("no se puede activar sin cliente genérico (restricción de la base)", async () => {
      await expect(
        pool.query("UPDATE public.public_order_settings SET customer_id = NULL WHERE org_id = $1", [
          s.tenant.orgId,
        ]),
      ).rejects.toThrow();
    });

    it("si el cliente genérico se desactiva, la tienda deja de aceptar pedidos", async () => {
      await pool.query("UPDATE public.b2b_customers SET is_active = false WHERE id = $1", [
        s.generic,
      ]);
      expect((await catalog()).status).toBe(404);
      expect((await place(body())).status).toBe(404);
    });
  });

  describe("GET stores (portada, Fase 25)", () => {
    const list = async () => {
      const res = await http().get("/v1/public/stores");
      expect(res.status).toBe(200);
      return res.body as { stores: { slug: string; name: string; product_count: number }[] };
    };
    const mine = async () => (await list()).stores.find((x) => x.slug === s.tenant.slug);

    it("sin credenciales lista la tienda habilitada con su nombre y sus productos activos", async () => {
      // P1, P2 y LIST están activos; P3 no.
      expect(await mine()).toEqual({
        slug: s.tenant.slug,
        name: expect.stringMatching(/^Test /),
        product_count: 3,
      });
    });

    it("solo trae slug, nombre y cantidad: nada de la organización ni de sus clientes", async () => {
      const { stores } = await list();
      expect(stores.length).toBeGreaterThan(0);
      for (const store of stores) {
        expect(Object.keys(store).sort()).toEqual(["name", "product_count", "slug"]);
      }
      const text = JSON.stringify(stores);
      expect(text).not.toContain("Distribuidora Secreta");
      expect(text).not.toContain("CONSUMIDOR FINAL");
      expect(text).not.toContain(s.tenant.orgId);
    });

    it("una tienda sin pedidos públicos no sale", async () => {
      // `other` existe pero nunca los activó.
      expect((await list()).stores.find((x) => x.slug === other.slug)).toBeUndefined();
    });

    it("al apagar los pedidos públicos, a una tienda inactiva o con el cliente genérico inactivo la sacan de la lista", async () => {
      await pool.query(
        "UPDATE public.public_order_settings SET enabled = false WHERE org_id = $1",
        [s.tenant.orgId],
      );
      expect(await mine()).toBeUndefined();
      await pool.query("UPDATE public.public_order_settings SET enabled = true WHERE org_id = $1", [
        s.tenant.orgId,
      ]);
      expect(await mine()).toBeDefined();
      await pool.query("UPDATE public.organizations SET is_active = false WHERE id = $1", [
        s.tenant.orgId,
      ]);
      expect(await mine()).toBeUndefined();
      await pool.query("UPDATE public.organizations SET is_active = true WHERE id = $1", [
        s.tenant.orgId,
      ]);
      await pool.query("UPDATE public.b2b_customers SET is_active = false WHERE id = $1", [
        s.generic,
      ]);
      expect(await mine()).toBeUndefined();
    });

    it("sale por orden de nombre", async () => {
      const { stores } = await list();
      const names = stores.map((x) => x.name.toLowerCase());
      expect(names).toEqual([...names].sort());
    });

    it("las tiendas de la lista responden en su catálogo público (la misma regla)", async () => {
      const { stores } = await list();
      const res = await catalog(stores[0]!.slug);
      expect(res.status).toBe(200);
    });
  });

  describe("GET catalog", () => {
    it("no pide autenticación y muestra el precio público en USD y Bs", async () => {
      const res = await catalog();
      expect(res.status).toBe(200);
      expect(res.body.store).toEqual({
        name: expect.any(String),
        slug: s.tenant.slug,
        rate_bs: 40,
        help_phone: "+582869999999",
      });
      const bySku = Object.fromEntries(res.body.items.map((i: { sku: string }) => [i.sku, i]));
      expect(Object.keys(bySku).sort()).toEqual(["LIST", "P1", "P2"]); // sin el inactivo ni el de otra tienda
      expect(bySku.P1).toMatchObject({
        price_usd: 10,
        price_bs: 400,
        stock: 50,
        category: "Víveres",
      });
      // La lista pública (9), no la mayorista (6) ni el precio base (10).
      expect(bySku.LIST).toMatchObject({ price_usd: 9, price_bs: 360 });
      expect(res.body.categories).toEqual([
        { name: "Limpieza", count: 1 },
        { name: "Víveres", count: 2 },
      ]);
      expect(res.body.total).toBe(3);
    });

    it("filtra por categoría, existencias y búsqueda sin tildes ni mayúsculas", async () => {
      const skus = async (q: string) =>
        (await catalog(s.tenant.slug, q)).body.items.map((i: { sku: string }) => i.sku);
      expect(await skus("?category=Víveres")).toEqual(["P2", "P1"]); // por nombre: Aceite, Harina
      expect(await skus("?in_stock=1")).toEqual(["P1", "LIST"]);
      expect(await skus("?q=MAIZ")).toEqual(["P1"]);
      expect(await skus("?q=aceite%20girasol")).toEqual(["P2"]);
      expect(await skus("?q=zzz")).toEqual([]);
      expect(await skus("?q=%25")).toEqual([]); // los comodines de LIKE no abren todo
    });

    it("pagina y informa el total aunque la página esté vacía", async () => {
      const p1 = await catalog(s.tenant.slug, "?limit=2&page=1");
      expect(p1.body.items).toHaveLength(2);
      expect(p1.body.total).toBe(3);
      const p2 = await catalog(s.tenant.slug, "?limit=2&page=2");
      expect(p2.body.items).toHaveLength(1);
      const p9 = await catalog(s.tenant.slug, "?limit=2&page=9");
      expect(p9.body.items).toHaveLength(0);
      expect(p9.body.total).toBe(3);
    });

    it("rechaza parámetros inválidos o desconocidos", async () => {
      for (const q of ["?limit=500", "?page=0", "?page=abc", "?otro=1", "?in_stock=0"]) {
        expect((await catalog(s.tenant.slug, q)).status).toBe(400);
      }
    });

    it("no filtra datos de clientes ni de otras tiendas", async () => {
      const text = JSON.stringify((await catalog()).body);
      for (const secret of [
        "C-SAINT",
        "Distribuidora Secreta",
        "CONSUMIDOR",
        "AJENO",
        "J-000000000",
      ]) {
        expect(text).not.toContain(secret);
      }
    });
  });

  describe("POST quote", () => {
    const quote = (payload: unknown, slug = s.tenant.slug) =>
      http()
        .post(`/v1/public/orgs/${slug}/quote`)
        .send(payload as object);

    it("cotiza con el precio público, junta SKU repetidos y separa los que ya no existen", async () => {
      const res = await quote({
        items: [
          { sku: "P1", quantity: 2 },
          { sku: "LIST", quantity: 1 },
          { sku: "P1", quantity: 1 },
          { sku: "P3", quantity: 1 }, // inactivo
          { sku: "NOPE", quantity: 1 },
        ],
      });
      expect(res.status).toBe(200);
      expect(res.body.items).toEqual([
        { sku: "P1", name: "Harina de maíz", quantity: 3, unit_price_usd: 10, line_total_usd: 30 },
        { sku: "LIST", name: "Jabón", quantity: 1, unit_price_usd: 9, line_total_usd: 9 },
      ]);
      expect(res.body.unavailable.sort()).toEqual(["NOPE", "P3"]);
      expect(res.body).toMatchObject({ total_usd: 39, total_bs: 1560, rate_bs: 40 });
      expect(await dbOrders()).toHaveLength(0);
    });

    it("404 si la tienda no acepta pedidos públicos y 400 con un cuerpo inválido", async () => {
      expect((await quote({ items: [{ sku: "P1", quantity: 1 }] }, "no-existe")).status).toBe(404);
      expect((await quote({ items: [] })).status).toBe(400);
      expect((await quote({ items: [{ sku: "P1", quantity: 0 }] })).status).toBe(400);
      expect((await quote({ items: [{ sku: "P1", quantity: 1 }], total: 1 })).status).toBe(400);
    });
  });

  describe("POST orders", () => {
    it("cédula nueva: queda en el cliente genérico con los datos de quien pidió, sin crédito", async () => {
      const res = await place(body({ document: "V-99.888.777", note: "Retiro a las 4" }));
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        status: "received",
        total_usd: 20,
        total_bs: 800,
        rate_bs: 40,
        pay_at_store: true,
        duplicate: false,
        items: [
          {
            sku: "P1",
            name: "Harina de maíz",
            quantity: 2,
            unit_price_usd: 10,
            line_total_usd: 20,
          },
        ],
      });
      expect(res.body.reference).toMatch(/^[0-9A-F]{8}$/);

      const [row] = await dbOrders();
      expect(row).toMatchObject({
        customer_id: s.generic,
        channel: "web_public",
        status: "pending_sync",
        pay_at_store: true,
        contact_name: "María Pérez",
        contact_phone: "+584121234567",
        contact_document: "V99888777",
        source_ref: expect.stringMatching(/^pub:/),
      });
      expect(row.notes).toBe(
        "Pedido web · María Pérez · V99888777 · +584121234567 · Paga en la tienda · Nota: Retiro a las 4",
      );
    });

    it("cédula de un cliente de Saint: el pedido es suyo, con el precio PÚBLICO y sin revelar nada de él", async () => {
      // Guardada como «V-12.345.678»; la persona escribe «12345678».
      const res = await place(
        body({ document: "12345678", items: [{ sku: "LIST", quantity: 1 }] }),
      );
      expect(res.status).toBe(201);
      expect(res.body.total_usd).toBe(9); // público, no los 6 de la lista mayorista del cliente
      const [row] = await dbOrders();
      expect(row.customer_id).toBe(s.saint);
      expect(row.items).toEqual([{ sku: "LIST", quantity: 1, unit_price_usd: 9 }]);
      // Sin crédito: el cliente tiene límite 0 y deuda 500, y el pedido igual entra.
      expect(row.status).toBe("pending_sync");

      const text = JSON.stringify(res.body);
      for (const secret of ["C-SAINT", "Distribuidora Secreta", "credit", "debt", s.saint]) {
        expect(text).not.toContain(secret);
      }
    });

    it("la respuesta tiene la misma forma con una cédula conocida y con una desconocida", async () => {
      const known = await place(body({ document: "V-12.345.678" }));
      const unknown = await place(body({ document: "V-55.555.555" }));
      expect(known.status).toBe(unknown.status);
      expect(Object.keys(known.body).sort()).toEqual(Object.keys(unknown.body).sort());
      expect(known.body.items[0]).toEqual(unknown.body.items[0]);
    });

    it("un cliente inactivo o dos clientes con la misma cédula van al genérico", async () => {
      await pool.query("UPDATE public.b2b_customers SET is_active = false WHERE id = $1", [
        s.saint,
      ]);
      expect((await place(body())).status).toBe(201);
      await pool.query("UPDATE public.b2b_customers SET is_active = true WHERE id = $1", [s.saint]);
      await customer(s.tenant.orgId, "C-DUP", "V-12345678");
      expect((await place(body())).status).toBe(201);
      const rows = await dbOrders();
      expect(rows.map((r) => r.customer_id)).toEqual([s.generic, s.generic]);
    });

    it("el cliente genérico no se puede «encontrar» con su propia cédula", async () => {
      await pool.query("UPDATE public.b2b_customers SET tax_id = 'V-99.888.777' WHERE id = $1", [
        s.generic,
      ]);
      const res = await place(body({ document: "V99888777" }));
      expect(res.status).toBe(201);
      expect((await dbOrders())[0]!.customer_id).toBe(s.generic);
    });

    it("la misma clave devuelve el mismo pedido y no crea otro", async () => {
      const payload = body();
      const first = await place(payload);
      const again = await place(payload);
      expect(first.status).toBe(201);
      expect(again.status).toBe(201);
      expect(again.body.reference).toBe(first.body.reference);
      expect(first.body.duplicate).toBe(false);
      expect(again.body.duplicate).toBe(true);
      expect(await dbOrders()).toHaveLength(1);
    });

    it("diez envíos simultáneos con la misma clave crean un solo pedido", async () => {
      const payload = body();
      const results = await Promise.all(Array.from({ length: 10 }, () => place(payload)));
      expect(results.every((r) => r.status === 201)).toBe(true);
      expect(new Set(results.map((r) => r.body.reference)).size).toBe(1);
      expect(await dbOrders()).toHaveLength(1);
    });

    it("la clave de una tienda no sirve en otra", async () => {
      await pool.query(
        "INSERT INTO public.b2b_customers (org_id, erp_customer_code, tax_id, business_name) VALUES ($1, 'CF', 'J-0', 'CF')",
        [other.orgId],
      );
      const payload = body();
      await place(payload);
      expect((await place(payload, other.slug)).status).toBe(404); // la otra tienda no acepta pedidos públicos
      expect(await dbOrders()).toHaveLength(1);
    });

    it("el agente ve el pedido como borrador pendiente del cliente que corresponde", async () => {
      await place(body({ document: "V-99.888.777" }));
      await place(body({ document: "12345678" }));
      const res = await http().get("/v1/orders/pending").set("x-api-key", s.tenant.apiKey);
      expect(res.status).toBe(200);
      const codes = res.body.orders.map((o: { customer_code: string }) => o.customer_code).sort();
      expect(codes).toEqual(["C-SAINT", "CF"]);
      expect(res.body.orders[0].notes).toMatch(/^Pedido web · María Pérez · /);
    });

    describe("validación", () => {
      it.each([
        ["campo de más (precio)", { total_usd: 1 }],
        ["campo de más (cliente)", { customerId: randomUUID() }],
        ["cédula inválida", { document: "abc" }],
        ["teléfono inválido", { phone: "123" }],
        ["nombre con símbolos", { firstName: "<b>x</b>" }],
        ["sin líneas", { items: [] }],
        ["cantidad cero", { items: [{ sku: "P1", quantity: 0 }] }],
        ["cantidad decimal", { items: [{ sku: "P1", quantity: 1.5 }] }],
        [
          "precio dentro de la línea",
          { items: [{ sku: "P1", quantity: 1, unit_price_usd: 0.01 }] },
        ],
        ["clave que no es UUID", { idempotencyKey: "uno" }],
        ["nota larguísima", { note: "x".repeat(400) }],
      ])("400: %s", async (_name, over) => {
        const res = await place(body(over));
        expect(res.status).toBe(400);
        expect(await dbOrders()).toHaveLength(0);
      });

      it.each(["document", "firstName", "lastName", "phone", "idempotencyKey", "items"])(
        "400 si falta %s",
        async (field) => {
          const payload = body() as Record<string, unknown>;
          delete payload[field];
          expect((await place(payload)).status).toBe(400);
        },
      );

      it("422 con un SKU inexistente, inactivo o de otra tienda (sin crear nada)", async () => {
        for (const sku of ["NOPE", "P3", "AJENO"]) {
          const res = await place(body({ items: [{ sku, quantity: 1 }] }));
          expect(res.status).toBe(422);
          expect(res.body.skus).toEqual([sku]);
        }
        expect(await dbOrders()).toHaveLength(0);
      });

      it("422 con un SKU repetido", async () => {
        const res = await place(
          body({
            items: [
              { sku: "P1", quantity: 1 },
              { sku: "P1", quantity: 2 },
            ],
          }),
        );
        expect(res.status).toBe(422);
      });

      it("el teléfono se guarda normalizado a +58 sin importar cómo se escribió", async () => {
        await place(body({ phone: "(0286) 923-4567" }));
        expect((await dbOrders())[0]!.contact_phone).toBe("+582869234567");
      });
    });
  });
});
