import "reflect-metadata";
import { randomBytes, randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { Pool } from "pg";
import { agentManifestResponseSchema } from "@erp-web-bridge/shared-types";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/setup";
import { cleanup, createTenant, newPool, type TestTenant } from "./helpers";

// Una firma con la forma correcta (64 bytes en base64): la API no la verifica, la verifica el agente.
const fakeSignature = () => randomBytes(64).toString("base64");

describe("manifiesto de actualización del agente (Postgres real)", () => {
  let app: INestApplication;
  let pool: Pool;
  let a: TestTenant;
  const orgs: string[] = [];
  // Plataforma propia de la corrida: no se mezcla con releases reales ni con otras pruebas.
  const platform = `t${randomUUID().slice(0, 8)}-amd64`;
  const otherPlatform = `t${randomUUID().slice(0, 8)}-arm64`;

  const addRelease = (
    version: string,
    over: { platform?: string; active?: boolean; notes?: string | null } = {},
  ) =>
    pool.query(
      `INSERT INTO public.agent_releases (version, platform, url, sha256, size_bytes, signature, notes, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        version,
        over.platform ?? platform,
        `https://descargas.example.com/erp-agent-${version}.exe`,
        randomBytes(32).toString("hex"),
        2_000_000,
        fakeSignature(),
        over.notes ?? null,
        over.active ?? true,
      ],
    );

  const manifest = (key: string | undefined, query: string) => {
    const req = request(app.getHttpServer()).get(`/v1/agent/manifest${query}`);
    return key === undefined ? req : req.set("x-api-key", key);
  };

  beforeAll(async () => {
    pool = newPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false });
    configureApp(app);
    await app.init();
    a = await createTenant(pool);
    orgs.push(a.orgId);
  });

  afterEach(async () => {
    await pool.query("DELETE FROM public.agent_releases WHERE platform = ANY($1::text[])", [
      [platform, otherPlatform],
    ]);
  });

  afterAll(async () => {
    await cleanup(pool, orgs);
    await app.close();
    await pool.end();
  });

  it("sin releases devuelve release: null", async () => {
    const res = await manifest(a.apiKey, `?platform=${platform}`).expect(200);
    expect(res.body).toEqual({ release: null });
  });

  it("devuelve la más reciente por orden semver, no por texto ni por fecha", async () => {
    await addRelease("1.9.0");
    await addRelease("1.10.0");
    await addRelease("1.10.0-rc.1");
    await addRelease("0.9.9");
    const res = await manifest(a.apiKey, `?platform=${platform}&current=1.0.0`).expect(200);
    expect(res.body.release.version).toBe("1.10.0");
    expect(agentManifestResponseSchema.safeParse(res.body).success).toBe(true);
  });

  it("una versión estable gana a su prerelease", async () => {
    await addRelease("2.0.0-rc.1");
    await addRelease("2.0.0");
    expect(
      (await manifest(a.apiKey, `?platform=${platform}`).expect(200)).body.release.version,
    ).toBe("2.0.0");
  });

  it("trae versión, URL, SHA-256, tamaño, firma y notas", async () => {
    await addRelease("3.1.4", { notes: "Corrige la cola" });
    const { release } = (await manifest(a.apiKey, `?platform=${platform}`).expect(200)).body;
    expect(release).toMatchObject({
      version: "3.1.4",
      platform,
      url: "https://descargas.example.com/erp-agent-3.1.4.exe",
      size_bytes: 2_000_000,
      notes: "Corrige la cola",
    });
    expect(release.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.from(release.signature, "base64")).toHaveLength(64);
    expect(new Date(release.published_at).getTime()).not.toBeNaN();
  });

  it("no ofrece las releases retiradas ni las de otra plataforma", async () => {
    await addRelease("1.0.0");
    await addRelease("2.0.0", { active: false });
    await addRelease("9.0.0", { platform: otherPlatform });
    expect(
      (await manifest(a.apiKey, `?platform=${platform}`).expect(200)).body.release.version,
    ).toBe("1.0.0");
    expect(
      (await manifest(a.apiKey, `?platform=${otherPlatform}`).expect(200)).body.release.version,
    ).toBe("9.0.0");
  });

  it("exige la x-api-key de una organización activa", async () => {
    await manifest(undefined, `?platform=${platform}`).expect(401);
    await manifest("clave-falsa", `?platform=${platform}`).expect(401);
    const inactive = await createTenant(pool, { isActive: false });
    orgs.push(inactive.orgId);
    await manifest(inactive.apiKey, `?platform=${platform}`).expect(401);
  });

  it("rechaza consultas inválidas con 400", async () => {
    for (const q of [
      "",
      "?platform=",
      "?platform=../etc",
      `?platform=${platform}&current=v1`,
      `?platform=${platform}&extra=1`,
    ]) {
      await manifest(a.apiKey, q).expect(400);
    }
  });

  it("la tabla rechaza datos mal formados aunque alguien inserte a mano", async () => {
    const insert = (version: string, sha: string, sig: string) =>
      pool.query(
        `INSERT INTO public.agent_releases (version, platform, url, sha256, size_bytes, signature)
         VALUES ($1, $2, 'https://x.example.com/a.exe', $3, 10, $4)`,
        [version, platform, sha, sig],
      );
    const sha = "a".repeat(64);
    const sig = fakeSignature();
    await expect(insert("v1", sha, sig)).rejects.toThrow(/check/i);
    await expect(insert("1.0.0", "ZZ", sig)).rejects.toThrow(/check/i);
    await expect(insert("1.0.0", sha, "corta")).rejects.toThrow(/check/i);
    await insert("1.0.0", sha, sig);
    await expect(insert("1.0.0", sha, sig)).rejects.toThrow(/unique|duplicate/i);
  });

  it("el latido guarda y borra la nota de actualización", async () => {
    const beat = (body: object) =>
      request(app.getHttpServer())
        .post("/v1/agent/heartbeat")
        .set("x-api-key", a.apiKey)
        .send(body);
    const note = async () =>
      (
        await pool.query<{ n: string | null; v: string | null }>(
          "SELECT agent_update_note AS n, agent_version AS v FROM public.organizations WHERE id = $1",
          [a.orgId],
        )
      ).rows[0]!;

    await beat({
      agent_version: "1.0.0",
      update_note: "revertida a 1.0.0: la 2.0.0 no arrancó",
    }).expect(200);
    expect(await note()).toEqual({ n: "revertida a 1.0.0: la 2.0.0 no arrancó", v: "1.0.0" });
    // Un latido sin la clave no toca la nota.
    await beat({ agent_version: "1.0.0" }).expect(200);
    expect((await note()).n).toBe("revertida a 1.0.0: la 2.0.0 no arrancó");
    // null la borra.
    await beat({ agent_version: "1.0.0", update_note: null }).expect(200);
    expect((await note()).n).toBeNull();
    await beat({ agent_version: "1.0.0", update_note: "" }).expect(400);
  });
});
