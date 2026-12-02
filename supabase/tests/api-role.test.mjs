// Fase 20.6: el rol `erp_api` (migración ..0900), con el que conecta la API, tiene los mínimos privilegios.
//
// Dos partes: (1) una MATRIZ explícita de permisos, para que una tabla nueva no llegue a la API sin que alguien lo
// decida a propósito, y (2) pruebas de lo que `erp_api` NO puede hacer, entrando de verdad con su contraseña (solo en
// la base local: la de la nube la pone scripts/setup-api-role.mjs y no se conoce aquí).

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import pg from "pg";

const DB_URL =
  process.env.SUPABASE_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const LOCAL = /@(127\.0\.0\.1|localhost)[:/]/.test(DB_URL);
const LOCAL_PASSWORD = "erp_api_local_dev"; // valor de desarrollo, no un secreto (lo pone el seed)

const admin = new pg.Pool({ connectionString: DB_URL, max: 2 });
after(() => admin.end());

/** Lo que `erp_api` puede en cada tabla de `public` y `private`. Cualquier otra tabla: nada. */
const MATRIX = {
  "public.agent_releases": ["SELECT"],
  "public.notification_recipients": ["SELECT"],
  "public.notification_settings": ["SELECT"],
  "public.notification_templates": ["SELECT"],
  "public.org_members": ["SELECT"],
  "public.price_lists": ["SELECT"],
  "public.public_order_settings": ["SELECT"],
  "public.product_price_tiers": ["SELECT"],
  "public.product_prices": ["SELECT"],
  "public.whatsapp_numbers": ["SELECT"],
  "public.whatsapp_settings": ["SELECT"],
  "public.b2b_customers": ["INSERT", "SELECT", "UPDATE"],
  "public.notification_events": ["INSERT", "SELECT", "UPDATE"],
  "public.notification_outbox": ["INSERT", "SELECT", "UPDATE"],
  "public.products": ["INSERT", "SELECT", "UPDATE"],
  "public.sync_logs": ["INSERT", "SELECT", "UPDATE"],
  "public.web_orders": ["INSERT", "SELECT", "UPDATE"],
  "public.whatsapp_consumers": ["INSERT", "SELECT", "UPDATE"],
  "public.whatsapp_conversations": ["INSERT", "SELECT", "UPDATE"],
  "public.whatsapp_inbound": ["INSERT", "SELECT", "UPDATE"],
  "public.whatsapp_outbound": ["INSERT", "SELECT", "UPDATE"],
  "public.exchange_rates": ["INSERT", "SELECT"],
  "public.organizations": ["SELECT"], // más UPDATE por columnas (abajo)
  "private.rate_limit_hits": ["INSERT", "SELECT", "UPDATE"],
};
const ORG_UPDATE_COLUMNS = [
  "agent_offline_notified_at",
  "agent_offline_wa_notified_at",
  "agent_update_note",
  "agent_version",
  "api_key_previous_last_used_at",
  "last_heartbeat_at",
  "last_sync_at",
  "rate_auto_checked_at",
  "rate_auto_detail",
  "rate_auto_ok_at",
  "rate_auto_provider",
  "rate_auto_status",
];

describe("erp_api: atributos y matriz de permisos", () => {
  it("no es superusuario ni crea bases, roles ni réplicas, y no hereda de `authenticated`", async () => {
    const { rows } = await admin.query(
      `SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls, rolinherit, rolcanlogin
         FROM pg_roles WHERE rolname = 'erp_api'`,
    );
    assert.deepEqual(rows[0], {
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolreplication: false,
      rolbypassrls: true, // el aislamiento de las rutas del agente lo hace el código; las de usuario pasan por RLS
      rolinherit: false,
      rolcanlogin: true,
    });
  });

  it("solo es miembro de `authenticated` (para SET LOCAL ROLE en las rutas de usuario)", async () => {
    const { rows } = await admin.query(
      `SELECT r.rolname FROM pg_auth_members m
         JOIN pg_roles r ON r.oid = m.roleid
         JOIN pg_roles u ON u.oid = m.member
        WHERE u.rolname = 'erp_api' ORDER BY 1`,
    );
    assert.deepEqual(
      rows.map((r) => r.rolname),
      ["authenticated"],
    );
  });

  it("la matriz de permisos por tabla es exactamente la prevista (una tabla nueva no entra sola)", async () => {
    const { rows } = await admin.query(
      `SELECT table_schema || '.' || table_name AS t, privilege_type AS p
         FROM information_schema.role_table_grants
        WHERE grantee = 'erp_api' ORDER BY 1, 2`,
    );
    const got = {};
    for (const r of rows) (got[r.t] ??= []).push(r.p);
    assert.deepEqual(got, MATRIX);
  });

  it("ninguna tabla da DELETE, TRUNCATE, REFERENCES ni TRIGGER a la API", async () => {
    const { rows } = await admin.query(
      `SELECT table_schema || '.' || table_name AS t, privilege_type AS p
         FROM information_schema.role_table_grants
        WHERE grantee = 'erp_api' AND privilege_type IN ('DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')`,
    );
    assert.deepEqual(rows, []);
  });

  it("en `organizations` solo puede actualizar las columnas de estado (no la clave del agente, el nombre ni el slug)", async () => {
    const { rows } = await admin.query(
      `SELECT column_name AS c FROM information_schema.column_privileges
        WHERE grantee = 'erp_api' AND table_schema = 'public' AND table_name = 'organizations'
          AND privilege_type = 'UPDATE' ORDER BY 1`,
    );
    assert.deepEqual(
      rows.map((r) => r.c),
      ORG_UPDATE_COLUMNS,
    );
  });

  it("no es dueño de nada y no tiene permisos sobre los esquemas internos de Supabase", async () => {
    const owned = await admin.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner WHERE r.rolname = 'erp_api'`,
    );
    assert.equal(owned.rows[0].n, 0);
    for (const schema of ["auth", "vault", "storage", "cron", "extensions", "supabase_migrations"]) {
      const { rows } = await admin.query(
        `SELECT has_schema_privilege('erp_api', $1, 'USAGE') AS u, has_schema_privilege('erp_api', $1, 'CREATE') AS c`,
        [schema],
      );
      if (rows.length) assert.equal(rows[0].c, false, `CREATE en ${schema}`);
    }
    for (const schema of ["public", "private"]) {
      const { rows } = await admin.query(`SELECT has_schema_privilege('erp_api', $1, 'CREATE') AS c`, [schema]);
      assert.equal(rows[0].c, false, `no puede crear objetos en ${schema}`);
    }
  });
});

describe("erp_api: entrando como la API (solo en la base local)", { skip: !LOCAL }, () => {
  /** @type {pg.Client} */
  let api;

  before(async () => {
    await admin.query(`ALTER ROLE erp_api WITH PASSWORD '${LOCAL_PASSWORD}'`);
    const url = new URL(DB_URL);
    url.username = "erp_api";
    url.password = LOCAL_PASSWORD;
    api = new pg.Client({ connectionString: url.toString() });
    await api.connect();
  });
  after(async () => api?.end());

  /** Ejecuta una sentencia en una transacción que se revierte y devuelve el error (o null). */
  const tryIt = async (sql, params = []) => {
    await api.query("BEGIN");
    try {
      await api.query(sql, params);
      return null;
    } catch (e) {
      return e;
    } finally {
      await api.query("ROLLBACK");
    }
  };
  const denied = async (sql, what) => {
    const e = await tryIt(sql);
    assert.ok(e, `debía fallar: ${what}`);
    assert.match(e.message, /permission denied|must be owner|must be superuser|no existe|does not exist/i, `${what}: ${e.message}`);
  };

  it("entra como erp_api y no puede volver a ser otro (ni postgres ni service_role)", async () => {
    assert.equal((await api.query("SELECT current_user AS u")).rows[0].u, "erp_api");
    await denied("SET ROLE postgres", "SET ROLE postgres");
    await denied("SET ROLE service_role", "SET ROLE service_role");
    await denied("SET ROLE supabase_admin", "SET ROLE supabase_admin");
  });

  it("no puede borrar ni modificar el esquema: DROP, ALTER, TRUNCATE, CREATE", async () => {
    await denied("DROP TABLE public.products", "DROP TABLE");
    await denied("ALTER TABLE public.products ADD COLUMN x int", "ALTER TABLE");
    await denied("TRUNCATE public.web_orders", "TRUNCATE");
    await denied("CREATE TABLE public.intruso (a int)", "CREATE TABLE en public");
    await denied("CREATE TABLE private.intruso (a int)", "CREATE TABLE en private");
    await denied("CREATE FUNCTION public.f() RETURNS int LANGUAGE sql AS 'select 1'", "CREATE FUNCTION");
    await denied("DROP SCHEMA private CASCADE", "DROP SCHEMA");
  });

  it("no puede borrar filas de nada (ni organizaciones, ni pedidos, ni productos)", async () => {
    for (const t of ["organizations", "web_orders", "products", "b2b_customers", "whatsapp_inbound", "exchange_rates"]) {
      await denied(`DELETE FROM public.${t}`, `DELETE ${t}`);
    }
  });

  it("no puede leer ni tocar usuarios, secretos ni roles", async () => {
    await denied("SELECT * FROM auth.users", "leer auth.users");
    await denied("SELECT * FROM auth.identities", "leer auth.identities");
    await denied("UPDATE auth.users SET email = 'x@x.test'", "escribir auth.users");
    await denied("SELECT * FROM vault.secrets", "leer vault.secrets");
    await denied("SELECT * FROM vault.decrypted_secrets", "leer vault.decrypted_secrets");
    await denied("SELECT * FROM cron.job", "leer cron.job");
    await denied("SELECT * FROM supabase_migrations.schema_migrations", "leer las migraciones");
    await denied("CREATE ROLE intruso LOGIN", "CREATE ROLE");
    await denied("ALTER ROLE postgres PASSWORD 'x'", "ALTER ROLE postgres");
    await denied("ALTER ROLE erp_api SUPERUSER", "auto-ascenso");
    await denied("GRANT postgres TO erp_api", "GRANT postgres");
  });

  it("no puede leer lo que no usa: las solicitudes de acceso (solo por funciones de usuario)", async () => {
    await denied("SELECT * FROM public.customer_access_requests", "customer_access_requests");
  });

  it("no puede cambiar la clave del agente ni el nombre de una organización (solo columnas de estado)", async () => {
    await denied("UPDATE public.organizations SET api_key_hash = 'x'", "api_key_hash");
    await denied("UPDATE public.organizations SET api_key_hash_previous = 'x'", "api_key_hash_previous");
    await denied("UPDATE public.organizations SET name = 'x'", "name");
    await denied("UPDATE public.organizations SET slug = 'x'", "slug");
    await denied("UPDATE public.organizations SET is_active = false", "is_active");
    await denied("INSERT INTO public.organizations (name, slug, erp_type, api_key_hash) VALUES ('a','b','mock','c')", "crear organizaciones");
  });

  it("no puede llamar a las funciones de rotación ni a las de avisos (son de quien opera la plataforma)", async () => {
    await denied("SELECT private.rotate_agent_key('x', repeat('a', 64), 60, false)", "rotate_agent_key");
    await denied("SELECT private.revoke_previous_agent_key('x')", "revoke_previous_agent_key");
  });

  it("las tasas son un historial: se anotan, no se corrigen", async () => {
    await denied("UPDATE public.exchange_rates SET rate_bs = 1", "UPDATE exchange_rates");
  });

  it("sí puede lo que la API necesita: leer, escribir su estado y pasar a `authenticated` en una transacción", async () => {
    assert.equal(await tryIt("SELECT count(*) FROM public.products"), null);
    assert.equal(await tryIt("SELECT api_key_hash, api_key_hash_previous FROM public.organizations LIMIT 1"), null);
    assert.equal(await tryIt("UPDATE public.organizations SET last_sync_at = now() WHERE false"), null);
    assert.equal(await tryIt("SELECT count(*) FROM private.rate_limit_hits"), null);
    await api.query("BEGIN");
    try {
      await api.query("SET LOCAL ROLE authenticated");
      assert.equal((await api.query("SELECT current_user AS u")).rows[0].u, "authenticated");
    } finally {
      await api.query("ROLLBACK");
    }
  });
});
