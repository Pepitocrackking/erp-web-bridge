import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { Pool } from "pg";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/setup";
import { cleanup, createTenant, newPool, type TestTenant } from "./helpers";

describe("GET /v1/agent/status: lo que la nube sabe del agente (Postgres real)", () => {
  let app: INestApplication;
  let pool: Pool;
  let a: TestTenant;
  let b: TestTenant;
  const orgs: string[] = [];

  beforeAll(async () => {
    pool = newPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false });
    configureApp(app);
    await app.init();
  });
  beforeEach(async () => {
    a = await createTenant(pool);
    b = await createTenant(pool);
    orgs.push(a.orgId, b.orgId);
  });
  afterAll(async () => {
    await cleanup(pool, orgs);
    await app.close();
    await pool.end();
  });

  const status = (key?: string) => {
    const req = request(app.getHttpServer()).get("/v1/agent/status");
    return key ? req.set("x-api-key", key) : req;
  };
  const heartbeat = (key: string, version = "1.2.3") =>
    request(app.getHttpServer())
      .post("/v1/agent/heartbeat")
      .set("x-api-key", key)
      .send({ agent_version: version, queue_depth: 0 });

  it("una organización que nunca habló devuelve nulos y la hora del servidor", async () => {
    const res = await status(a.apiKey);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      server_time: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      agent_version: null,
      last_heartbeat_at: null,
      last_sync_at: null,
    });
    expect(Math.abs(Date.parse(res.body.server_time) - Date.now())).toBeLessThan(60_000);
  });

  it("tras un latido muestra la versión y la hora, que es posterior a la hora previa del servidor", async () => {
    const before = (await status(a.apiKey)).body.server_time as string;
    expect((await heartbeat(a.apiKey, "2.0.1")).status).toBe(200);
    const res = await status(a.apiKey);
    expect(res.body.agent_version).toBe("2.0.1");
    expect(Date.parse(res.body.last_heartbeat_at)).toBeGreaterThanOrEqual(Date.parse(before));
    expect(Date.parse(res.body.server_time)).toBeGreaterThanOrEqual(
      Date.parse(res.body.last_heartbeat_at),
    );
    expect(res.body.last_sync_at).toBeNull();
  });

  it("muestra la última sincronización cuando el agente envía un lote", async () => {
    const sent = await request(app.getHttpServer())
      .post("/v1/sync/products")
      .set("x-api-key", a.apiKey)
      .send({
        batch_id: randomUUID(),
        sent_at: new Date().toISOString(),
        kind: "products",
        full_reconciliation: false,
        records: [
          {
            sku: "P1",
            name: "Producto",
            category: "General",
            price_usd: 1,
            stock: 1,
            active: true,
            sync_hash: "h1",
          },
        ],
      });
    expect(sent.status).toBe(200);
    const res = await status(a.apiKey);
    expect(res.body.last_sync_at).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
  });

  it("cada clave ve SOLO su organización", async () => {
    await heartbeat(a.apiKey, "9.9.9");
    const other = await status(b.apiKey);
    expect(other.body.agent_version).toBeNull();
    expect(other.body.last_heartbeat_at).toBeNull();
  });

  it("exige la clave del agente: sin clave, falsa o de un usuario, 401", async () => {
    expect((await status()).status).toBe(401);
    expect((await status("clave-que-no-existe")).status).toBe(401);
    const asUser = await request(app.getHttpServer())
      .get("/v1/agent/status")
      .set("Authorization", "Bearer abc.def.ghi");
    expect(asUser.status).toBe(401);
  });

  it("una organización inactiva no puede consultarlo", async () => {
    const t = await createTenant(pool, { isActive: false });
    orgs.push(t.orgId);
    expect((await status(t.apiKey)).status).toBe(401);
  });
});
