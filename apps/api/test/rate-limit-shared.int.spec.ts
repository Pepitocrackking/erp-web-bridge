import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { Pool } from "pg";
import { AppModule } from "../src/app.module";
import { PostgresThrottlerStorage } from "../src/common/postgres-throttler.storage";
import { configureApp } from "../src/setup";
import { newPool } from "./helpers";

const LIMIT = 6;

async function createApp(): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ bodyParser: false });
  configureApp(app);
  await app.init();
  return app;
}

describe("rate limiting compartido entre instancias (Postgres)", () => {
  let pool: Pool;
  const saved: Record<string, string | undefined> = {};
  const apps: INestApplication[] = [];

  beforeAll(async () => {
    for (const [k, v] of Object.entries({
      RATE_LIMIT_STORE: "postgres",
      RATE_LIMIT_WINDOW_SECONDS: "30",
      RATE_LIMIT_DEFAULT: String(LIMIT),
    })) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    pool = newPool();
    await pool.query("DELETE FROM private.rate_limit_hits");
    apps.push(await createApp(), await createApp());
  });

  afterAll(async () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await pool.query("DELETE FROM private.rate_limit_hits");
    for (const a of apps) await a.close();
    await pool.end();
  });

  const hit = (i: number) => request(apps[i].getHttpServer()).get("/v1/orders/pending");

  it("dos instancias suman sobre el mismo contador: el límite es global, no por instancia", async () => {
    // Alternando entre las dos instancias, la petición n.º LIMIT+1 recibe el 429 aunque cada una
    // haya visto solo la mitad. Con contadores en memoria, ninguna llegaría a 429 aquí.
    const statuses: number[] = [];
    for (let n = 0; n < LIMIT; n++) statuses.push((await hit(n % 2)).status);
    expect(statuses).toEqual(Array(LIMIT).fill(401));
    expect((await hit(0)).status).toBe(429);
    expect((await hit(1)).status).toBe(429);
  });

  it("ráfaga simultánea repartida entre las dos instancias: pasan exactamente LIMIT, ni una más", async () => {
    await pool.query("DELETE FROM private.rate_limit_hits");
    const res = await Promise.all(Array.from({ length: 30 }, (_, n) => hit(n % 2)));
    const ok = res.filter((r) => r.status === 401).length;
    const limited = res.filter((r) => r.status === 429).length;
    expect({ ok, limited }).toEqual({ ok: LIMIT, limited: 30 - LIMIT });
  });

  it("no limita /health ni deja filas para él", async () => {
    await pool.query("DELETE FROM private.rate_limit_hits");
    for (let n = 0; n < LIMIT * 3; n++) {
      await request(apps[n % 2].getHttpServer())
        .get("/health")
        .expect(200);
    }
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM private.rate_limit_hits");
    expect(rows[0].n).toBe(0);
  });
});

describe("PostgresThrottlerStorage", () => {
  let pool: Pool;
  beforeAll(() => {
    pool = newPool();
  });
  afterAll(async () => {
    await pool.query("DELETE FROM private.rate_limit_hits WHERE key LIKE 'unit:%'");
    await pool.end();
  });

  it("cuenta, bloquea pasado el límite y reinicia la ventana al vencer", async () => {
    const storage = new PostgresThrottlerStorage(pool);
    const key = `u${Math.random()}`;
    const hit = () => storage.increment(key, 1000, 2, 1000, "unit");
    expect(await hit()).toMatchObject({ totalHits: 1, isBlocked: false });
    expect(await hit()).toMatchObject({ totalHits: 2, isBlocked: false });
    const third = await hit();
    expect(third).toMatchObject({ totalHits: 3, isBlocked: true });
    expect(third.timeToExpire).toBeGreaterThanOrEqual(1);
    expect(third.timeToBlockExpire).toBeGreaterThanOrEqual(1);
    await new Promise((r) => setTimeout(r, 1100));
    expect(await hit()).toMatchObject({ totalHits: 1, isBlocked: false });
    await pool.query("DELETE FROM private.rate_limit_hits WHERE key LIKE '%' || $1", [key]);
  });

  it("si la base falla, deja pasar la petición en vez de tumbar la API", async () => {
    const broken = new PostgresThrottlerStorage({
      query: () => Promise.reject(new Error("conexión caída")),
    } as never);
    expect(await broken.increment("k", 60_000, 5, 60_000, "x")).toMatchObject({
      isBlocked: false,
      totalHits: 1,
    });
  });
});
