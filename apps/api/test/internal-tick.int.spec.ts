import "reflect-metadata";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { Pool } from "pg";
import { AppModule } from "../src/app.module";
import { configureApp, setupDocs } from "../src/setup";
import { cleanup, createTenant, newPool } from "./helpers";

const SECRET = "s".repeat(40);

async function appWith(env: Record<string, string | undefined>): Promise<INestApplication> {
  const before: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    before[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleRef.createNestApplication({ bodyParser: false });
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

describe("endpoints internos /v1/internal/tick/* (Postgres real)", () => {
  let pool: Pool;
  let server: Server;
  let app: INestApplication;
  let off: INestApplication;
  const orgs: string[] = [];

  beforeAll(async () => {
    pool = newPool();
    // Fuente de tasa simulada: el respaldo en JSON; el BCV real queda apuntando a un puerto cerrado.
    server = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ promedio: 52.5, fechaActualizacion: "2026-11-30" }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    app = await appWith({
      INTERNAL_TICK_SECRET: SECRET,
      BCV_URL: "http://127.0.0.1:1/",
      BCV_FALLBACK_URL: `${base}/api`,
      BCV_TIMEOUT_MS: "1500",
    });
    off = await appWith({ INTERNAL_TICK_SECRET: undefined });
  });

  afterAll(async () => {
    await cleanup(pool, orgs);
    await app.close();
    await off.close();
    await pool.end();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  const post = (a: INestApplication, path: string, secret?: string) => {
    const r = request(a.getHttpServer()).post(`/v1/internal/tick/${path}`);
    return secret === undefined ? r : r.set("x-internal-secret", secret);
  };

  describe("acceso", () => {
    it.each(["rate", "alerts", "notifications", "whatsapp"])(
      "%s: sin cabecera o con un secreto equivocado responde 404 (no revela que la ruta existe)",
      async (job) => {
        await post(app, job).expect(404);
        await post(app, job, "otro-secreto").expect(404);
        await post(app, job, SECRET.slice(0, -1)).expect(404);
        await post(app, job, SECRET + "x").expect(404);
      },
    );

    it("sin INTERNAL_TICK_SECRET los endpoints no existen, ni siquiera con una cabecera cualquiera", async () => {
      await post(off, "rate").expect(404);
      await post(off, "rate", "").expect(404);
      await post(off, "rate", SECRET).expect(404);
    });

    it("un secreto de menos de 32 caracteres se rechaza al configurar (queda apagado)", async () => {
      const short = await appWith({ INTERNAL_TICK_SECRET: "corto" });
      try {
        await post(short, "rate", "corto").expect(404);
      } finally {
        await short.close();
      }
    });

    it("solo acepta POST", async () => {
      await request(app.getHttpServer())
        .get("/v1/internal/tick/rate")
        .set("x-internal-secret", SECRET)
        .expect(404);
    });

    it("no aparece en la especificación pública", async () => {
      const spec = await request(app.getHttpServer()).get("/openapi.json");
      expect(spec.status).toBe(200);
      const paths = Object.keys(spec.body.paths);
      expect(paths).toContain("/health");
      expect(paths.some((p) => p.includes("internal"))).toBe(false);
    });
  });

  describe("con el secreto correcto", () => {
    it("whatsapp (el bot) responde 200 con cuántos mensajes atendió", async () => {
      const res = await post(app, "whatsapp", SECRET).expect(200);
      expect(res.body).toEqual({
        processed: expect.any(Number),
        failed: expect.any(Number),
        outbound: { sent: 0, failed: 0, retried: 0, dropped: 0 },
      });
    });

    it("alerts y notifications responden 200 con su resumen", async () => {
      const alerts = await post(app, "alerts", SECRET).expect(200);
      expect(alerts.body).toEqual({ offline: 0, online: 0 });
      const notif = await post(app, "notifications", SECRET).expect(200);
      expect(notif.body).toEqual(
        expect.objectContaining({ offline: expect.any(Number), sent: expect.any(Number) }),
      );
    });

    it("rate: varios disparos a la vez procesan a cada organización una sola vez", async () => {
      const t = await createTenant(pool);
      orgs.push(t.orgId);
      await pool.query(
        `UPDATE public.organizations
            SET rate_auto_enabled = true, rate_auto_checked_at = NULL, exchange_rate_bs = 50
          WHERE id = $1`,
        [t.orgId],
      );

      const results = await Promise.all(
        Array.from({ length: 6 }, () => post(app, "rate", SECRET).expect(200)),
      );
      for (const r of results) expect(r.body).toEqual({ processed: expect.any(Number) });

      const history = await pool.query(
        "SELECT rate_bs::float AS rate, source FROM public.exchange_rates WHERE org_id = $1",
        [t.orgId],
      );
      expect(history.rows).toEqual([{ rate: 52.5, source: "bcv" }]);
    });
  });
});
