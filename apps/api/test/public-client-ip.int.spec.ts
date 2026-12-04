import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/setup";

const SECRET = "s".repeat(40);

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
  return {
    app,
    restore: () => {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    },
  };
}

/** Cuántas de `n` peticiones a la ruta pasan antes del primer 429. */
async function allowed(
  app: INestApplication,
  path: string,
  headers: Record<string, string>,
  n = 8,
): Promise<number> {
  let ok = 0;
  for (let i = 0; i < n; i++) {
    const res = await request(app.getHttpServer()).get(path).set(headers);
    if (res.status === 429) break;
    ok++;
  }
  return ok;
}

const PUBLIC = "/v1/public/orgs/no-existe/catalog"; // 404 (la tienda no existe), pero pasa por el límite igual

describe("límite por IP con la IP del visitante reenviada por la web", () => {
  describe("con WEB_FORWARD_SECRET", () => {
    let app: INestApplication;
    let restore: () => void;
    beforeAll(async () => {
      ({ app, restore } = await startApp({
        WEB_FORWARD_SECRET: SECRET,
        RATE_LIMIT_DEFAULT: "3",
        RATE_LIMIT_WINDOW_SECONDS: "60",
        RATE_LIMIT_STORE: "memory",
      }));
    });
    afterAll(async () => {
      restore();
      await app.close();
    });

    it("la lista de tiendas de la portada también tiene su cupo por visitante", async () => {
      const web = (ip: string) => ({ "x-web-secret": SECRET, "x-client-ip": ip });
      expect(await allowed(app, "/v1/public/stores", web("203.0.113.50"))).toBe(3);
      expect(await allowed(app, "/v1/public/stores", web("203.0.113.51"))).toBe(3);
    });

    it("cada visitante tiene su propio cupo en las rutas públicas", async () => {
      const web = (ip: string) => ({ "x-web-secret": SECRET, "x-client-ip": ip });
      expect(await allowed(app, PUBLIC, web("203.0.113.10"))).toBe(3);
      // Otro visitante no ve el cupo del primero...
      expect(await allowed(app, PUBLIC, web("203.0.113.11"))).toBe(3);
      expect(await allowed(app, PUBLIC, web("2001:db8::1"))).toBe(3);
      // ...y el primero sigue bloqueado.
      expect(await allowed(app, PUBLIC, web("203.0.113.10"))).toBe(0);
    });

    it("con un secreto equivocado, o sin secreto, cuenta la IP de la conexión (no se puede falsificar)", async () => {
      expect(
        await allowed(app, PUBLIC, {
          "x-web-secret": "x".repeat(40),
          "x-client-ip": "198.51.100.1",
        }),
      ).toBe(3);
      // Los siguientes comparten el cupo de la conexión: ya está gastado.
      expect(await allowed(app, PUBLIC, { "x-client-ip": "198.51.100.2" })).toBe(0);
      expect(
        await allowed(app, PUBLIC, { "x-web-secret": SECRET + "x", "x-client-ip": "198.51.100.3" }),
      ).toBe(0);
    });

    it("una IP mal formada se ignora", async () => {
      expect(
        await allowed(app, PUBLIC, { "x-web-secret": SECRET, "x-client-ip": "no-es-una-ip" }),
      ).toBe(0); // cuenta la conexión, que ya está gastada
    });

    it("fuera de /v1/public la cabecera no sirve: no se puede repartir el cupo de otras rutas", async () => {
      const spread = (i: number) => ({ "x-web-secret": SECRET, "x-client-ip": `192.0.2.${i}` });
      let ok = 0;
      for (let i = 1; i <= 8; i++) {
        const res = await request(app.getHttpServer()).get("/v1/agent/manifest").set(spread(i));
        if (res.status === 429) break;
        ok++;
      }
      expect(ok).toBe(3);
    });
  });

  describe("sin WEB_FORWARD_SECRET (o con uno corto)", () => {
    let app: INestApplication;
    let restore: () => void;
    beforeAll(async () => {
      ({ app, restore } = await startApp({
        WEB_FORWARD_SECRET: "corto",
        RATE_LIMIT_DEFAULT: "3",
        RATE_LIMIT_WINDOW_SECONDS: "60",
        RATE_LIMIT_STORE: "memory",
      }));
    });
    afterAll(async () => {
      restore();
      await app.close();
    });

    it("la cabecera no cambia nada: todos comparten el cupo de la conexión", async () => {
      expect(
        await allowed(app, PUBLIC, { "x-web-secret": "corto", "x-client-ip": "203.0.113.50" }),
      ).toBe(3);
      expect(
        await allowed(app, PUBLIC, { "x-web-secret": "corto", "x-client-ip": "203.0.113.51" }),
      ).toBe(0);
    });
  });
});
