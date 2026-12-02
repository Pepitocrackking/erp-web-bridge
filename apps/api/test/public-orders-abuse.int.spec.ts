import "reflect-metadata";
import http from "node:http";
import { randomUUID } from "node:crypto";
import { Logger, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { Pool } from "pg";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/setup";
import { cleanup, createTenant, newPool, type TestTenant } from "./helpers";

/** Un número de teléfono y una cédula distintos en cada llamada (los límites cuentan por ellos). */
let counter = 0;
const unique = () => {
  counter += 1;
  return {
    document: `V-${20_000_000 + counter}`,
    phone: `0414-${String(1_000_000 + counter).slice(-7)}`,
  };
};

const body = (over: Record<string, unknown> = {}) => ({
  ...unique(),
  firstName: "María",
  lastName: "Pérez",
  items: [{ sku: "P1", quantity: 1 }],
  idempotencyKey: randomUUID(),
  ...over,
});

/** Prepara una tienda con catálogo, cliente genérico, un cliente de Saint y pedidos públicos activados. */
async function seedStore(pool: Pool): Promise<{ tenant: TestTenant; saintDoc: string }> {
  const tenant = await createTenant(pool);
  await pool.query(
    `INSERT INTO public.products (org_id, erp_sku, name, price_usd, stock, sync_hash)
     VALUES ($1, 'P1', 'Producto 1', 10, 100, 'h')`,
    [tenant.orgId],
  );
  const generic = randomUUID();
  await pool.query(
    `INSERT INTO public.b2b_customers (id, org_id, erp_customer_code, tax_id, business_name)
     VALUES ($1, $2, 'CF', 'J-000000000', 'CONSUMIDOR FINAL'), ($3, $2, 'C-SAINT', 'V-12.345.678', 'Cliente de Saint')`,
    [generic, tenant.orgId, randomUUID()],
  );
  await pool.query(
    "INSERT INTO public.public_order_settings (org_id, enabled, customer_id) VALUES ($1, true, $2)",
    [tenant.orgId, generic],
  );
  return { tenant, saintDoc: "12345678" };
}

async function startApp(env: Record<string, string>) {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ bodyParser: false });
  configureApp(app);
  await app.init();
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  return { app, restore };
}

describe("pedidos públicos: límites por cédula, teléfono y tienda (Postgres real)", () => {
  let app: INestApplication;
  let restore: () => void;
  let pool: Pool;
  let t: TestTenant;
  let saintDoc: string;
  const orgs: string[] = [];

  beforeAll(async () => {
    pool = newPool();
    ({ app, restore } = await startApp({
      PUBLIC_ORDER_DOC_LIMIT: "3",
      PUBLIC_ORDER_PHONE_LIMIT: "4",
      PUBLIC_ORDER_ORG_LIMIT: "6",
      PUBLIC_ORDER_WINDOW_MINUTES: "60",
    }));
  });
  beforeEach(async () => {
    ({ tenant: t, saintDoc } = await seedStore(pool));
    orgs.push(t.orgId);
  });
  afterAll(async () => {
    restore();
    await cleanup(pool, orgs);
    await app.close();
    await pool.end();
  });

  const place = (payload: unknown, slug = t.slug) =>
    request(app.getHttpServer())
      .post(`/v1/public/orgs/${slug}/orders`)
      .send(payload as object);
  const count = async () =>
    Number(
      (await pool.query("SELECT count(*) AS n FROM public.web_orders WHERE org_id = $1", [t.orgId]))
        .rows[0].n,
    );

  it("por cédula: el pedido 4 de la misma cédula en la hora recibe 429 con Retry-After", async () => {
    const doc = "V-30.111.222";
    for (let i = 0; i < 3; i++) expect((await place(body({ document: doc }))).status).toBe(201);
    const blocked = await place(body({ document: doc }));
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    expect(Number(blocked.headers["retry-after"])).toBeLessThanOrEqual(3600);
    expect(await count()).toBe(3);
    // Otra cédula no se ve afectada.
    expect((await place(body())).status).toBe(201);
  });

  it("por teléfono: el pedido 5 del mismo teléfono recibe 429", async () => {
    const phone = "0412-5550000";
    for (let i = 0; i < 4; i++) expect((await place(body({ phone }))).status).toBe(201);
    expect((await place(body({ phone }))).status).toBe(429);
    // El mismo teléfono escrito de otra forma es el mismo teléfono.
    expect((await place(body({ phone: "+58 412 5550000" }))).status).toBe(429);
    expect(await count()).toBe(4);
  });

  it("por tienda: el pedido 7 de la hora recibe 429 aunque cada uno traiga cédula y teléfono nuevos", async () => {
    for (let i = 0; i < 6; i++) expect((await place(body())).status).toBe(201);
    expect((await place(body())).status).toBe(429);
    expect(await count()).toBe(6);
  });

  it("insistir con una cédula bloqueada no gasta el tope de la tienda", async () => {
    const doc = "V-31.000.001";
    for (let i = 0; i < 3; i++) expect((await place(body({ document: doc }))).status).toBe(201);
    for (let i = 0; i < 10; i++) expect((await place(body({ document: doc }))).status).toBe(429);
    // La tienda lleva 3 de 6: caben 3 más, no menos.
    for (let i = 0; i < 3; i++) expect((await place(body())).status).toBe(201);
    expect((await place(body())).status).toBe(429);
  });

  it("los tres límites contestan lo mismo: no se sabe cuál saltó", async () => {
    const byDoc = await (async () => {
      const doc = "V-32.000.001";
      for (let i = 0; i < 3; i++) await place(body({ document: doc }));
      return place(body({ document: doc }));
    })();
    const phone = "0416-7770000";
    for (let i = 0; i < 4; i++) await place(body({ phone }));
    const byPhone = await place(body({ phone }));
    expect(byDoc.status).toBe(429);
    expect(byPhone.status).toBe(429);
    expect(byDoc.body).toEqual(byPhone.body);
  });

  it("los límites de una tienda no afectan a otra", async () => {
    const other = await seedStore(pool);
    orgs.push(other.tenant.orgId);
    const doc = "V-33.000.001";
    for (let i = 0; i < 3; i++) await place(body({ document: doc }));
    expect((await place(body({ document: doc }))).status).toBe(429);
    expect((await place(body({ document: doc }), other.tenant.slug)).status).toBe(201);
  });

  it("reintentar con la misma clave no gasta límite y devuelve siempre el mismo pedido", async () => {
    const payload = body({ document: "V-34.000.001" });
    const refs = new Set<string>();
    for (let i = 0; i < 10; i++) {
      const r = await place(payload);
      expect(r.status).toBe(201);
      refs.add(r.body.reference);
    }
    expect(refs.size).toBe(1);
    expect(await count()).toBe(1);
    // Quedaban 2 pedidos de esa cédula.
    expect((await place(body({ document: "V-34.000.001" }))).status).toBe(201);
    expect((await place(body({ document: "V-34.000.001" }))).status).toBe(201);
    expect((await place(body({ document: "V-34.000.001" }))).status).toBe(429);
  });

  it("las claves de conteo no guardan la cédula ni el teléfono en claro", async () => {
    await place(body({ document: "V-35.123.456", phone: "0424-9876543" }));
    const { rows } = await pool.query<{ key: string }>(
      "SELECT key FROM private.rate_limit_hits WHERE key LIKE 'pub:%'",
    );
    expect(rows.length).toBeGreaterThanOrEqual(3);
    for (const { key } of rows) {
      expect(key).toMatch(/^pub:(doc|phone|org):[0-9a-f]{32}$/);
      expect(key).not.toMatch(/35123456|9876543/);
    }
  });

  describe("campo trampa", () => {
    it("lleno: contesta como si lo recibiera, no crea nada y no gasta límites", async () => {
      const before = await pool.query(
        "SELECT count(*) AS n FROM private.rate_limit_hits WHERE key LIKE 'pub:%'",
      );
      const res = await place(body({ website: "http://spam.example" }));
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: "received", pay_at_store: true, duplicate: false });
      expect(res.body.reference).toMatch(/^[0-9A-F]{8}$/);
      expect(await count()).toBe(0);
      const after = await pool.query(
        "SELECT count(*) AS n FROM private.rate_limit_hits WHERE key LIKE 'pub:%'",
      );
      expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    it("vacío o solo espacios: es un pedido normal", async () => {
      expect((await place(body({ website: "" }))).status).toBe(201);
      expect((await place(body({ website: "   " }))).status).toBe(201);
      expect(await count()).toBe(2);
    });

    it("un robot con la trampa llena no puede sondear tiendas: la tienda inexistente sigue siendo 404", async () => {
      expect((await place(body({ website: "x" }), "no-existe")).status).toBe(404);
    });
  });

  describe("tamaño del cuerpo", () => {
    it("más de 16 KB: 413 antes de leerlo, sin crear nada", async () => {
      const res = await place(body({ note: "x".repeat(20_000) }));
      expect(res.status).toBe(413);
      expect(await count()).toBe(0);
    });

    it("un pedido de 60 líneas cabe", async () => {
      const items = Array.from({ length: 60 }, (_, i) => ({ sku: `S${i}`, quantity: 1 }));
      const res = await place(body({ items }));
      expect(res.status).toBe(422); // pasó el tamaño y la forma; los SKU no existen
    });

    it("más de 60 líneas o más de 10.000 unidades: 400", async () => {
      const many = Array.from({ length: 61 }, (_, i) => ({ sku: `S${i}`, quantity: 1 }));
      expect((await place(body({ items: many }))).status).toBe(400);
      expect((await place(body({ items: [{ sku: "P1", quantity: 10_001 }] }))).status).toBe(400);
      expect(await count()).toBe(0);
    });

    it("sin longitud declarada (envío troceado): 411", async () => {
      await app.listen(0, "127.0.0.1");
      const { port } = app.getHttpServer().address() as { port: number };
      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port,
            method: "POST",
            path: `/v1/public/orgs/${t.slug}/orders`,
            headers: { "content-type": "application/json", "transfer-encoding": "chunked" },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          },
        );
        req.on("error", reject);
        req.write(JSON.stringify(body()));
        req.end();
      });
      expect(status).toBe(411);
      expect(await count()).toBe(0);
    });
  });

  describe("enumeración de cédulas", () => {
    it("cédula de un cliente y cédula desconocida dan respuestas indistinguibles, también en los errores", async () => {
      const known = (over: Record<string, unknown> = {}) =>
        place(body({ document: saintDoc, ...over }));
      const unknown = (over: Record<string, unknown> = {}) =>
        place(body({ document: "V-50.000.001", ...over }));

      const bad = { items: [{ sku: "NOPE", quantity: 1 }] };
      const [k422, u422] = [await known(bad), await unknown(bad)];
      expect(k422.status).toBe(422);
      expect(k422.status).toBe(u422.status);
      expect(k422.body).toEqual(u422.body);

      const [k201, u201] = [await known(), await unknown()];
      expect(k201.status).toBe(u201.status);
      expect(Object.keys(k201.body).sort()).toEqual(Object.keys(u201.body).sort());
      expect(k201.body.items).toEqual(u201.body.items);
      expect(k201.body.total_usd).toBe(u201.body.total_usd);
    });

    it("probar cédulas sin parar no revela nada: o es un pedido normal o es 429 igual para todas", async () => {
      const statuses = new Set<number>();
      const bodies = new Set<string>();
      for (let i = 0; i < 12; i++) {
        const res = await place(body({ document: i % 2 ? saintDoc : `V-6${i}.000.000` }));
        statuses.add(res.status);
        if (res.status === 429) bodies.add(JSON.stringify(res.body));
      }
      expect([...statuses].sort()).toEqual([201, 429]); // 6 pedidos de la tienda y luego el tope
      expect(bodies.size).toBe(1);
    });

    it("un documento inválido dice solo que el formato es inválido", async () => {
      const res = await place(body({ document: "abc" }));
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).not.toMatch(/existe|cliente|registrad/i);
    });
  });

  describe("privacidad en los registros", () => {
    it("el registro de la API no lleva la cédula ni el teléfono, ni en pedidos buenos ni en fallidos", async () => {
      const lines: string[] = [];
      const record = (message: unknown, ...rest: unknown[]) => {
        lines.push(
          [message, ...rest].map((m) => (m instanceof Error ? m.stack : String(m))).join(" "),
        );
      };
      const spies = (["log", "warn", "error", "debug", "verbose"] as const).map((level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation(record as never),
      );
      const out = [process.stdout, process.stderr].map((stream) =>
        jest.spyOn(stream, "write").mockImplementation(((chunk: unknown) => {
          lines.push(String(chunk));
          return true;
        }) as never),
      );
      try {
        const doc = "V-36.987.654";
        const phone = "0426-8765432";
        await place(body({ document: doc, phone }));
        await place(body({ document: doc, phone, items: [{ sku: "NOPE", quantity: 1 }] }));
        await place(body({ document: doc, phone, website: "spam" }));
        await place(body({ document: "no es cédula", phone }));
        for (let i = 0; i < 5; i++) await place(body({ document: doc, phone }));
      } finally {
        [...spies, ...out].forEach((s) => s.mockRestore());
      }
      const log = lines.join("");
      expect(log).toMatch(/pedido público/); // sí se registra que pasó
      expect(log).toMatch(/campo trampa/);
      expect(log).not.toMatch(/36987654|36\.987\.654|8765432|María|Pérez/);
    });
  });
});

describe("pedidos públicos: ráfagas desde una misma IP", () => {
  let app: INestApplication;
  let restore: () => void;
  let pool: Pool;
  let t: TestTenant;
  const orgs: string[] = [];

  beforeAll(async () => {
    pool = newPool();
    ({ app, restore } = await startApp({
      RATE_LIMIT_WINDOW_SECONDS: "60",
      RATE_LIMIT_STRICT: "5",
      RATE_LIMIT_DEFAULT: "20",
      RATE_LIMIT_STORE: "memory",
    }));
    ({ tenant: t } = await seedStore(pool));
    orgs.push(t.orgId);
  });
  afterAll(async () => {
    restore();
    await cleanup(pool, orgs);
    await app.close();
    await pool.end();
  });

  it("30 pedidos seguidos con cédulas, teléfonos y claves distintos: solo entran los primeros 5", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 30; i++) {
      const r = await request(app.getHttpServer())
        .post(`/v1/public/orgs/${t.slug}/orders`)
        .send(body() as object);
      statuses.push(r.status);
      if (r.status === 429) expect(Number(r.headers["retry-after"])).toBeGreaterThan(0);
    }
    expect(statuses.filter((s) => s === 201)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(25);
    const n = await pool.query("SELECT count(*) AS n FROM public.web_orders WHERE org_id = $1", [
      t.orgId,
    ]);
    expect(Number(n.rows[0].n)).toBe(5);
  });

  it("el catálogo también tiene tope por IP", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 30; i++) {
      statuses.push(
        (await request(app.getHttpServer()).get(`/v1/public/orgs/${t.slug}/catalog`)).status,
      );
    }
    expect(statuses.filter((s) => s === 200)).toHaveLength(20);
    expect(statuses.filter((s) => s === 429)).toHaveLength(10);
  });
});
