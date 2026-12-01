import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import type { Pool } from "pg";
import { AppModule } from "../src/app.module";
import { hashApiKey } from "../src/auth/api-key";
import { configureApp } from "../src/setup";
import { cleanup, createTenant, newPool, type TestTenant } from "./helpers";

/**
 * Fase 20.5: rotación de la clave del agente. La nueva convive con la anterior durante un plazo (para que el agente
 * no se corte mientras se actualiza su agent.yaml) y la anterior se revoca sola al vencer o a mano.
 */
describe("rotación de la clave del agente (Postgres real)", () => {
  let app: INestApplication;
  let pool: Pool;
  const orgs: string[] = [];
  let t: TestTenant;

  beforeAll(async () => {
    pool = newPool();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false });
    configureApp(app);
    await app.init();
  });
  afterAll(async () => {
    await cleanup(pool, orgs);
    await app.close();
    await pool.end();
  });
  beforeEach(async () => {
    t = await createTenant(pool);
    orgs.push(t.orgId);
  });

  /** Lo que hace `scripts/agent-key.mjs rotate`: una función de SQL, para que sea probable aquí. */
  const rotate = async (slug: string, graceSeconds: number, force = false) => {
    const key = `rot_key_${randomUUID()}`;
    const r = await pool.query<{ r: { previous_expires_at: string | null } }>(
      `SELECT private.rotate_agent_key($1, $2, $3, $4) AS r`,
      [slug, hashApiKey(key), graceSeconds, force],
    );
    return { key, result: r.rows[0]!.r };
  };
  const call = (key: string) =>
    request(app.getHttpServer()).get("/v1/orders/pending").set("x-api-key", key);
  const row = async (orgId = t.orgId) =>
    (
      await pool.query(
        `SELECT api_key_hash, api_key_hash_previous, api_key_previous_expires_at,
                api_key_previous_last_used_at, api_key_rotated_at
           FROM public.organizations WHERE id = $1`,
        [orgId],
      )
    ).rows[0];

  it("durante el plazo valen la clave nueva y la anterior; después, solo la nueva", async () => {
    expect((await call(t.apiKey)).status).toBe(200);
    const { key: newKey, result } = await rotate(t.slug, 3600);
    expect(result.previous_expires_at).not.toBeNull();

    expect((await call(newKey)).status).toBe(200);
    expect((await call(t.apiKey)).status).toBe(200); // la anterior sigue valiendo en el plazo

    // Vence el plazo: la anterior deja de valer sin tocar nada más.
    await pool.query(
      `UPDATE public.organizations SET api_key_previous_expires_at = now() - interval '1 second' WHERE id = $1`,
      [t.orgId],
    );
    expect((await call(t.apiKey)).status).toBe(401);
    expect((await call(newKey)).status).toBe(200);
  });

  it("con plazo 0 la anterior se revoca al instante (clave comprometida)", async () => {
    const { key: newKey, result } = await rotate(t.slug, 0);
    expect(result.previous_expires_at).toBeNull();
    expect((await call(t.apiKey)).status).toBe(401);
    expect((await call(newKey)).status).toBe(200);
    expect((await row()).api_key_hash_previous).toBeNull();
  });

  it("se puede revocar la anterior a mano cuando el agente ya migró", async () => {
    const { key: newKey } = await rotate(t.slug, 3600);
    await pool.query(`SELECT private.revoke_previous_agent_key($1)`, [t.slug]);
    expect((await call(t.apiKey)).status).toBe(401);
    expect((await call(newKey)).status).toBe(200);
    const r = await row();
    expect(r.api_key_hash_previous).toBeNull();
    expect(r.api_key_previous_expires_at).toBeNull();
  });

  it("anota cuándo se usó la clave anterior (para saber si el agente ya migró) y la nueva no lo cuenta", async () => {
    const { key: newKey } = await rotate(t.slug, 3600);
    expect((await row()).api_key_previous_last_used_at).toBeNull();
    await call(newKey);
    expect((await row()).api_key_previous_last_used_at).toBeNull();
    await call(t.apiKey);
    // La anotación se hace sin esperar a la respuesta: se espera un instante a que llegue.
    let seen = null;
    for (let i = 0; i < 40 && !seen; i++) {
      seen = (await row()).api_key_previous_last_used_at;
      if (!seen) await new Promise((r) => setTimeout(r, 50));
    }
    expect(seen).not.toBeNull();
  });

  it("no deja rotar dos veces a la vez sin querer: la primera anterior se perdería", async () => {
    const first = await rotate(t.slug, 3600);
    await expect(rotate(t.slug, 3600)).rejects.toThrow(/rotation_in_progress/);
    // Nada cambió: la actual sigue siendo la primera nueva y la original sigue valiendo.
    expect((await call(first.key)).status).toBe(200);
    expect((await call(t.apiKey)).status).toBe(200);
    // Con force sí, y entonces la original deja de valer.
    const second = await rotate(t.slug, 3600, true);
    expect((await call(second.key)).status).toBe(200);
    expect((await call(first.key)).status).toBe(200); // ahora es la anterior
    expect((await call(t.apiKey)).status).toBe(401);
  });

  it("valida lo que recibe: organización inexistente, hash mal formado y plazo fuera de rango", async () => {
    await expect(rotate("no-existe-" + randomUUID(), 60)).rejects.toThrow(/org_not_found/);
    await expect(
      pool.query(`SELECT private.rotate_agent_key($1, 'no-es-un-hash', 60, false)`, [t.slug]),
    ).rejects.toThrow(/invalid_hash/);
    await expect(rotate(t.slug, -1)).rejects.toThrow(/invalid_grace/);
    await expect(rotate(t.slug, 31 * 86400)).rejects.toThrow(/invalid_grace/);
    // Una clave que ya es la actual no se puede «rotar» a sí misma.
    await expect(
      pool.query(`SELECT private.rotate_agent_key($1, $2, 60, false)`, [
        t.slug,
        hashApiKey(t.apiKey),
      ]),
    ).rejects.toThrow(/same_key/);
  });

  it("la clave anterior de una organización no autentica a otra", async () => {
    const other = await createTenant(pool);
    orgs.push(other.orgId);
    await rotate(t.slug, 3600);
    // t.apiKey (anterior de t) no abre la organización `other`; y las claves de `other` siguen siendo suyas.
    const res = await call(t.apiKey);
    expect(res.status).toBe(200);
    expect((await call(other.apiKey)).status).toBe(200);
    expect((await row(other.orgId)).api_key_hash_previous).toBeNull();
  });

  it("una organización inactiva no entra ni con la clave anterior", async () => {
    await rotate(t.slug, 3600);
    await pool.query(`UPDATE public.organizations SET is_active = false WHERE id = $1`, [t.orgId]);
    expect((await call(t.apiKey)).status).toBe(401);
  });

  it("los usuarios de la API de datos no ven ni las claves anteriores ni las funciones de rotación", async () => {
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL ROLE authenticated");
      await expect(
        c.query(`SELECT api_key_hash_previous FROM public.organizations`),
      ).rejects.toThrow(/permission denied/);
      await c.query("ROLLBACK");
      await c.query("BEGIN");
      await c.query("SET LOCAL ROLE authenticated");
      await expect(
        c.query(`SELECT private.rotate_agent_key('x', repeat('a', 64), 60, false)`),
      ).rejects.toThrow(/permission denied/);
    } finally {
      await c.query("ROLLBACK").catch(() => undefined);
      c.release();
    }
  });
});
