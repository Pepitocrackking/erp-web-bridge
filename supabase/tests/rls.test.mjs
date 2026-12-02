// Pruebas de RLS contra la base local de Supabase (`pnpm db:start`, luego `pnpm test:db`).
//
// Cada prueba corre en una transacción que se revierte, con dos tenants (A y B) y usuarios de
// cada rol. Las consultas se ejecutan con el rol Postgres `authenticated` (o `anon`) y los
// claims JWT en `request.jwt.claims`, que es exactamente lo que hace PostgREST. Nunca con
// service_role, que se salta RLS.

import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import pg from "pg";

const DB_URL =
  process.env.SUPABASE_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

const pool = new pg.Pool({ connectionString: DB_URL, max: 2 });
after(() => pool.end());

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const ORG_A = id(1);
const ORG_B = id(2);

const U_OWNER_A = id(11);
const U_ADMIN_A = id(12);
const U_STAFF_A = id(13);
const U_CUST_A1 = id(14);
const U_OWNER_B = id(21);
const U_CUST_B = id(22);
const U_NOBODY = id(99); // autenticado, sin membresía en ninguna organización

const C_A1 = id(101); // atado a U_CUST_A1, lista PL_A2
const C_A2 = id(102); // otro cliente de A, sin usuario
const C_B1 = id(103); // atado a U_CUST_B

const PL_A1 = id(201); // lista por defecto de A
const PL_A2 = id(202);
const PL_B = id(203);

const P_A_ACTIVE = id(301);
const P_A_INACTIVE = id(302);
const P_B = id(303);

const O_A1 = id(401); // cliente A1, pending_sync
const O_A2 = id(402); // cliente A2, pending_sync
const O_A1_SYNCED = id(403); // cliente A1, synced_to_erp
const O_B = id(404);

const ITEMS = JSON.stringify([{ sku: "X", quantity: 1, unit_price_usd: 1 }]);

async function seed(c) {
  await c.query(
    `INSERT INTO public.organizations (id, name, slug, erp_type, api_key_hash) VALUES
       ($1, 'Org A', 'org-a', 'mock', 'hash-a'),
       ($2, 'Org B', 'org-b', 'mock', 'hash-b')`,
    [ORG_A, ORG_B],
  );
  const users = [U_OWNER_A, U_ADMIN_A, U_STAFF_A, U_CUST_A1, U_OWNER_B, U_CUST_B, U_NOBODY];
  for (const u of users) {
    await c.query(
      `INSERT INTO auth.users (id, aud, role, email)
       VALUES ($1, 'authenticated', 'authenticated', $2)`,
      [u, `${u}@test.local`],
    );
  }
  await c.query(
    `INSERT INTO public.price_lists (id, org_id, code, name, is_default) VALUES
       ($1, $4, 'L1', 'Lista 1', true), ($2, $4, 'L2', 'Lista 2', false),
       ($3, $5, 'L1', 'Lista 1', true)`,
    [PL_A1, PL_A2, PL_B, ORG_A, ORG_B],
  );
  await c.query(
    `INSERT INTO public.products (id, org_id, erp_sku, name, price_usd, stock, sync_hash, is_active) VALUES
       ($1, $4, 'SKU-1', 'Activo A', 10, 5, 'h', true),
       ($2, $4, 'SKU-2', 'Inactivo A', 20, 5, 'h', false),
       ($3, $5, 'SKU-1', 'Activo B', 30, 5, 'h', true)`,
    [P_A_ACTIVE, P_A_INACTIVE, P_B, ORG_A, ORG_B],
  );
  await c.query(
    `INSERT INTO public.product_prices (org_id, product_id, price_list_id, price_usd) VALUES
       ($1, $3, $4, 9), ($1, $3, $5, 8), ($2, $6, $7, 7)`,
    [ORG_A, ORG_B, P_A_ACTIVE, PL_A1, PL_A2, P_B, PL_B],
  );
  await c.query(
    `INSERT INTO public.product_price_tiers (org_id, product_id, price_list_id, min_quantity, price_usd) VALUES
       ($1, $3, $4, 10, 8.5), ($1, $3, $4, 50, 8), ($1, $3, $5, 10, 7.5), ($2, $6, $7, 10, 6)`,
    [ORG_A, ORG_B, P_A_ACTIVE, PL_A1, PL_A2, P_B, PL_B],
  );
  await c.query(
    `INSERT INTO public.b2b_customers (id, org_id, erp_customer_code, tax_id, business_name, credit_limit_usd, price_list_id) VALUES
       ($1, $4, 'C1', 'J-1', 'Cliente A1', 1000, $5),
       ($2, $4, 'C2', 'J-2', 'Cliente A2', 500, NULL),
       ($3, $6, 'C1', 'J-3', 'Cliente B1', 800, NULL)`,
    [C_A1, C_A2, C_B1, ORG_A, PL_A2, ORG_B],
  );
  await c.query(
    `INSERT INTO public.org_members (org_id, user_id, role, customer_id) VALUES
       ($1, $3, 'owner', NULL), ($1, $4, 'admin', NULL), ($1, $5, 'staff', NULL),
       ($1, $6, 'customer', $7),
       ($2, $8, 'owner', NULL), ($2, $9, 'customer', $10)`,
    [ORG_A, ORG_B, U_OWNER_A, U_ADMIN_A, U_STAFF_A, U_CUST_A1, C_A1, U_OWNER_B, U_CUST_B, C_B1],
  );
  await c.query(
    `INSERT INTO public.web_orders (id, org_id, customer_id, status, total_usd, exchange_rate_used, items) VALUES
       ($1, $5, $6, 'pending_sync', 10, 40, $9),
       ($2, $5, $7, 'pending_sync', 20, 40, $9),
       ($3, $5, $6, 'synced_to_erp', 30, 40, $9),
       ($4, $8, $10, 'pending_sync', 40, 40, $9)`,
    [O_A1, O_A2, O_A1_SYNCED, O_B, ORG_A, C_A1, C_A2, ORG_B, ITEMS, C_B1],
  );
  await c.query(
    `INSERT INTO public.exchange_rates (org_id, rate_bs) VALUES ($1, 40), ($2, 41)`,
    [ORG_A, ORG_B],
  );
  await c.query(
    `INSERT INTO public.sync_logs (org_id, direction, entity, status) VALUES
       ($1, 'erp_to_cloud', 'products', 'success'), ($2, 'erp_to_cloud', 'products', 'success')`,
    [ORG_A, ORG_B],
  );
}

/** Ejecuta `fn` con los fixtures cargados, dentro de una transacción que siempre se revierte. */
async function withTenants(fn) {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await seed(c);
    await fn(c);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    c.release();
  }
}

/** Cambia la sesión al usuario (rol `authenticated`) o a `anon` si no se pasa usuario. */
async function as(c, userId) {
  await c.query("RESET ROLE");
  if (userId) {
    const claims = JSON.stringify({ sub: userId, role: "authenticated" });
    await c.query("SELECT set_config('request.jwt.claims', $1, true)", [claims]);
    await c.query("SET LOCAL ROLE authenticated");
  } else {
    await c.query("SELECT set_config('request.jwt.claims', '', true)");
    await c.query("SET LOCAL ROLE anon");
  }
}

/** Ejecuta una sentencia sin romper la transacción si falla. */
async function attempt(c, sql, params = []) {
  await c.query("SAVEPOINT attempt");
  try {
    const r = await c.query(sql, params);
    await c.query("RELEASE SAVEPOINT attempt");
    return { rows: r.rows, rowCount: r.rowCount };
  } catch (error) {
    await c.query("ROLLBACK TO SAVEPOINT attempt");
    return { error };
  }
}

/** Escritura bloqueada: o el motor la rechaza (42501 / FK) o RLS la deja en 0 filas. */
function assertBlocked(r, label) {
  if (r.error) {
    assert.ok(
      ["42501", "23503"].includes(r.error.code),
      `${label}: error inesperado ${r.error.code} ${r.error.message}`,
    );
  } else {
    assert.equal(r.rowCount, 0, `${label}: la escritura afectó ${r.rowCount} fila(s)`);
  }
}

function assertDenied(r, label) {
  assert.ok(r.error, `${label}: debía fallar`);
  assert.equal(r.error.code, "42501", `${label}: ${r.error.message}`);
}

const ids = (r) => r.rows.map((row) => row.id ?? row.org_id ?? row.user_id).sort();

describe("anon", () => {
  const tables = [
    "organizations",
    "org_members",
    "price_lists",
    "products",
    "product_prices",
    "product_price_tiers",
    "b2b_customers",
    "exchange_rates",
    "web_orders",
    "sync_logs",
    "catalog_categories",
  ];

  for (const t of tables) {
    it(`no puede leer ${t}`, () =>
      withTenants(async (c) => {
        await as(c, null);
        assertDenied(await attempt(c, `SELECT count(*) FROM public.${t}`), t);
      }));
  }

  it("no puede escribir", () =>
    withTenants(async (c) => {
      await as(c, null);
      assertDenied(
        await attempt(c, `INSERT INTO public.exchange_rates (org_id, rate_bs) VALUES ($1, 99)`, [
          ORG_A,
        ]),
        "insert tasa",
      );
      assertDenied(await attempt(c, `UPDATE public.products SET description = 'x'`), "update");
      assertDenied(await attempt(c, `DELETE FROM public.web_orders`), "delete");
    }));
});

describe("aislamiento de lectura entre tenants", () => {
  it("sin membresía no se ve nada", () =>
    withTenants(async (c) => {
      await as(c, U_NOBODY);
      for (const t of [
        "org_members",
        "price_lists",
        "products",
        "product_prices",
        "product_price_tiers",
        "b2b_customers",
        "web_orders",
        "exchange_rates",
        "sync_logs",
      ]) {
        const r = await attempt(c, `SELECT org_id FROM public.${t}`);
        assert.equal(r.rowCount, 0, `${t} visible sin membresía`);
      }
      const orgs = await attempt(c, `SELECT id FROM public.organizations`);
      assert.equal(orgs.rowCount, 0);
    }));

  it("el owner de A ve lo suyo (control positivo) y nada de B", () =>
    withTenants(async (c) => {
      await as(c, U_OWNER_A);
      const org = await attempt(c, `SELECT id FROM public.organizations`);
      assert.deepEqual(ids(org), [ORG_A]);

      const checks = {
        price_lists: [PL_A1, PL_A2],
        products: [P_A_ACTIVE, P_A_INACTIVE],
        b2b_customers: [C_A1, C_A2],
        web_orders: [O_A1, O_A2, O_A1_SYNCED],
      };
      for (const [t, expected] of Object.entries(checks)) {
        const r = await attempt(c, `SELECT id FROM public.${t}`);
        assert.deepEqual(ids(r), [...expected].sort(), t);
      }
      const members = await attempt(c, `SELECT user_id FROM public.org_members`);
      assert.deepEqual(ids(members), [U_OWNER_A, U_ADMIN_A, U_STAFF_A, U_CUST_A1].sort());

      for (const t of ["product_prices", "product_price_tiers", "exchange_rates", "sync_logs"]) {
        const r = await attempt(c, `SELECT org_id FROM public.${t}`);
        assert.ok(r.rowCount > 0, `${t}: control positivo vacío`);
        assert.ok(
          r.rows.every((row) => row.org_id === ORG_A),
          `${t}: aparecen filas de otra organización`,
        );
      }
    }));

  it("el owner de B no ve nada de A (simétrico)", () =>
    withTenants(async (c) => {
      await as(c, U_OWNER_B);
      for (const t of ["price_lists", "products", "b2b_customers", "web_orders"]) {
        const r = await attempt(c, `SELECT id, org_id FROM public.${t}`);
        assert.ok(r.rowCount > 0, `${t}: control positivo vacío`);
        assert.ok(
          r.rows.every((row) => row.org_id === ORG_B),
          `${t} filtra filas de A`,
        );
      }
    }));

  it("filtrar explícitamente por el org_id ajeno devuelve 0 filas", () =>
    withTenants(async (c) => {
      await as(c, U_OWNER_A);
      for (const t of [
        "organizations",
        "price_lists",
        "products",
        "b2b_customers",
        "web_orders",
        "exchange_rates",
        "sync_logs",
        "org_members",
        "product_prices",
        "product_price_tiers",
      ]) {
        const col = t === "organizations" ? "id" : "org_id";
        const r = await attempt(c, `SELECT 1 FROM public.${t} WHERE ${col} = $1`, [ORG_B]);
        assert.equal(r.rowCount, 0, t);
      }
    }));
});

describe("escrituras entre tenants (casos negativos)", () => {
  it("el owner de A no puede insertar en B", () =>
    withTenants(async (c) => {
      await as(c, U_OWNER_A);
      assertBlocked(
        await attempt(
          c,
          `INSERT INTO public.price_lists (org_id, code, name) VALUES ($1, 'X', 'X')`,
          [ORG_B],
        ),
        "price_lists",
      );
      assertBlocked(
        await attempt(
          c,
          `INSERT INTO public.product_prices (org_id, product_id, price_list_id, price_usd) VALUES ($1, $2, $3, 1)`,
          [ORG_B, P_B, PL_B],
        ),
        "product_prices",
      );
      assertBlocked(
        await attempt(
          c,
          `INSERT INTO public.product_price_tiers (org_id, product_id, price_list_id, min_quantity, price_usd) VALUES ($1, $2, $3, 5, 1)`,
          [ORG_B, P_B, PL_B],
        ),
        "product_price_tiers",
      );
      assertBlocked(
        await attempt(
          c,
          `INSERT INTO public.org_members (org_id, user_id, role) VALUES ($1, $2, 'admin')`,
          [ORG_B, U_NOBODY],
        ),
        "org_members",
      );
      assertBlocked(
        await attempt(
          c,
          `INSERT INTO public.exchange_rates (org_id, rate_bs, set_by) VALUES ($1, 999, $2)`,
          [ORG_B, U_OWNER_A],
        ),
        "exchange_rates",
      );
      assertBlocked(
        await attempt(
          c,
          `INSERT INTO public.web_orders (org_id, customer_id, total_usd, exchange_rate_used, items) VALUES ($1, $2, 1, 1, $3)`,
          [ORG_B, C_B1, ITEMS],
        ),
        "web_orders",
      );
      assertBlocked(
        await attempt(
          c,
          `INSERT INTO public.sync_logs (org_id, direction, entity, status) VALUES ($1, 'erp_to_cloud', 'products', 'success')`,
          [ORG_B],
        ),
        "sync_logs",
      );
    }));

  it("el owner de A no puede actualizar ni borrar datos de B", () =>
    withTenants(async (c) => {
      await as(c, U_OWNER_A);
      const writes = [
        ["org", `UPDATE public.organizations SET name = 'hackeada' WHERE id = $1`],
        ["products", `UPDATE public.products SET description = 'x' WHERE org_id = $1`],
        ["customers", `UPDATE public.b2b_customers SET price_list_id = NULL WHERE org_id = $1`],
        ["orders", `UPDATE public.web_orders SET status = 'cancelled' WHERE org_id = $1`],
        ["members update", `UPDATE public.org_members SET role = 'staff' WHERE org_id = $1`],
        ["members delete", `DELETE FROM public.org_members WHERE org_id = $1`],
        ["price_lists update", `UPDATE public.price_lists SET name = 'x' WHERE org_id = $1`],
        ["price_lists delete", `DELETE FROM public.price_lists WHERE org_id = $1`],
        ["prices update", `UPDATE public.product_prices SET price_usd = 0 WHERE org_id = $1`],
        ["prices delete", `DELETE FROM public.product_prices WHERE org_id = $1`],
        ["tiers update", `UPDATE public.product_price_tiers SET price_usd = 0 WHERE org_id = $1`],
        ["tiers delete", `DELETE FROM public.product_price_tiers WHERE org_id = $1`],
        ["products delete", `DELETE FROM public.products WHERE org_id = $1`],
        ["orders delete", `DELETE FROM public.web_orders WHERE org_id = $1`],
      ];
      for (const [label, sql] of writes) {
        assertBlocked(await attempt(c, sql, [ORG_B]), label);
      }
      // y B conserva todo intacto
      await c.query("RESET ROLE");
      const org = await c.query(`SELECT name FROM public.organizations WHERE id = $1`, [ORG_B]);
      assert.equal(org.rows[0].name, "Org B");
      const orders = await c.query(
        `SELECT count(*)::int AS n FROM public.web_orders WHERE org_id = $1 AND status = 'pending_sync'`,
        [ORG_B],
      );
      assert.equal(orders.rows[0].n, 1);
    }));

  it("un cliente de A no puede tocar datos de B", () =>
    withTenants(async (c) => {
      await as(c, U_CUST_A1);
      assertBlocked(
        await attempt(c, `UPDATE public.web_orders SET status = 'cancelled' WHERE id = $1`, [O_B]),
        "cancelar pedido de B",
      );
      assertBlocked(
        await attempt(c, `DELETE FROM public.b2b_customers WHERE id = $1`, [C_B1]),
        "borrar cliente de B",
      );
      assertBlocked(
        await attempt(
          c,
          `INSERT INTO public.org_members (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
          [ORG_B, U_CUST_A1],
        ),
        "auto-asignarse a B",
      );
    }));

  it("las claves foráneas compuestas impiden referenciar filas de otro tenant", () =>
    withTenants(async (c) => {
      await as(c, U_OWNER_A);
      // precio en org A apuntando a un producto de B
      const r1 = await attempt(
        c,
        `INSERT INTO public.product_prices (org_id, product_id, price_list_id, price_usd) VALUES ($1, $2, $3, 1)`,
        [ORG_A, P_B, PL_A1],
      );
      assert.equal(r1.error?.code, "23503", "producto de otro tenant");
      // cliente de A con lista de precios de B
      const r2 = await attempt(
        c,
        `UPDATE public.b2b_customers SET price_list_id = $2 WHERE id = $1`,
        [C_A1, PL_B],
      );
      assert.equal(r2.error?.code, "23503", "lista de otro tenant");
      // tramo en org A apuntando a un producto o a una lista de B
      const r3 = await attempt(
        c,
        `INSERT INTO public.product_price_tiers (org_id, product_id, price_list_id, min_quantity, price_usd) VALUES ($1, $2, $3, 5, 1)`,
        [ORG_A, P_B, PL_A1],
      );
      assert.equal(r3.error?.code, "23503", "tramo con producto de otro tenant");
      const r4 = await attempt(
        c,
        `INSERT INTO public.product_price_tiers (org_id, product_id, price_list_id, min_quantity, price_usd) VALUES ($1, $2, $3, 5, 1)`,
        [ORG_A, P_A_ACTIVE, PL_B],
      );
      assert.equal(r4.error?.code, "23503", "tramo con lista de otro tenant");
    }));
});

describe("roles dentro de una organización", () => {
  it("staff: lee todo el catálogo pero no administra", () =>
    withTenants(async (c) => {
      await as(c, U_STAFF_A);
      const products = await attempt(c, `SELECT id FROM public.products`);
      assert.deepEqual(ids(products), [P_A_ACTIVE, P_A_INACTIVE].sort());
      assert.ok((await attempt(c, `SELECT 1 FROM public.sync_logs`)).rowCount > 0);

      assertBlocked(
        await attempt(c, `UPDATE public.products SET description = 'x' WHERE id = $1`, [P_A_ACTIVE]),
        "editar producto",
      );
      assertBlocked(
        await attempt(c, `INSERT INTO public.price_lists (org_id, code, name) VALUES ($1, 'Z', 'Z')`, [
          ORG_A,
        ]),
        "crear lista",
      );
      assertBlocked(
        await attempt(
          c,
          `INSERT INTO public.exchange_rates (org_id, rate_bs, set_by) VALUES ($1, 50, $2)`,
          [ORG_A, U_STAFF_A],
        ),
        "fijar tasa",
      );
      assertBlocked(
        await attempt(c, `UPDATE public.org_members SET role = 'admin' WHERE user_id = $1`, [
          U_STAFF_A,
        ]),
        "autopromoverse",
      );
    }));

  it("staff: puede anular un pedido pendiente, no aprobarlo ni anular uno ya sincronizado", () =>
    withTenants(async (c) => {
      await as(c, U_STAFF_A);
      assertBlocked(
        await attempt(c, `UPDATE public.web_orders SET status = 'approved' WHERE id = $1`, [O_A1]),
        "aprobar",
      );
      assertBlocked(
        await attempt(c, `UPDATE public.web_orders SET status = 'cancelled' WHERE id = $1`, [
          O_A1_SYNCED,
        ]),
        "anular sincronizado",
      );
      const ok = await attempt(
        c,
        `UPDATE public.web_orders SET status = 'cancelled' WHERE id = $1`,
        [O_A1],
      );
      assert.equal(ok.rowCount, 1);
      assertDenied(
        await attempt(c, `UPDATE public.web_orders SET total_usd = 0 WHERE id = $1`, [O_A2]),
        "cambiar el total",
      );
    }));

  it("customer: solo ve su cliente, sus pedidos y el catálogo activo", () =>
    withTenants(async (c) => {
      await as(c, U_CUST_A1);
      assert.deepEqual(ids(await attempt(c, `SELECT id FROM public.b2b_customers`)), [C_A1]);
      assert.deepEqual(ids(await attempt(c, `SELECT id FROM public.web_orders`)), [
        O_A1,
        O_A1_SYNCED,
      ].sort());
      assert.deepEqual(ids(await attempt(c, `SELECT id FROM public.products`)), [P_A_ACTIVE]);
      assert.deepEqual(ids(await attempt(c, `SELECT id FROM public.price_lists`)), [PL_A2]);
      const prices = await attempt(c, `SELECT price_list_id, price_usd FROM public.product_prices`);
      assert.deepEqual(
        prices.rows.map((r) => [r.price_list_id, Number(r.price_usd)]),
        [[PL_A2, 8]],
      );
      const tiers = await attempt(
        c,
        `SELECT price_list_id, min_quantity, price_usd FROM public.product_price_tiers`,
      );
      assert.deepEqual(
        tiers.rows.map((r) => [r.price_list_id, Number(r.min_quantity), Number(r.price_usd)]),
        [[PL_A2, 10, 7.5]],
        "el comprador solo ve los tramos de su lista",
      );
      assert.equal((await attempt(c, `SELECT 1 FROM public.sync_logs`)).rowCount, 0);
      assert.deepEqual(ids(await attempt(c, `SELECT user_id FROM public.org_members`)), [U_CUST_A1]);
      assert.equal((await attempt(c, `SELECT 1 FROM public.exchange_rates`)).rowCount, 1);
    }));

  it("customer: no puede escribir pedidos, ni subir de rol, ni editar el catálogo", () =>
    withTenants(async (c) => {
      await as(c, U_CUST_A1);
      assertDenied(
        await attempt(
          c,
          `INSERT INTO public.web_orders (org_id, customer_id, total_usd, exchange_rate_used, items) VALUES ($1, $2, 1, 1, $3)`,
          [ORG_A, C_A1, ITEMS],
        ),
        "crear pedido directo",
      );
      assertBlocked(
        await attempt(c, `UPDATE public.web_orders SET status = 'cancelled' WHERE id = $1`, [O_A1]),
        "anular su pedido",
      );
      assertBlocked(
        await attempt(c, `UPDATE public.org_members SET role = 'owner' WHERE user_id = $1`, [
          U_CUST_A1,
        ]),
        "subir de rol",
      );
      assertBlocked(
        await attempt(c, `UPDATE public.b2b_customers SET price_list_id = $2 WHERE id = $1`, [
          C_A1,
          PL_A1,
        ]),
        "cambiarse de lista",
      );
      assertDenied(
        await attempt(c, `UPDATE public.b2b_customers SET credit_limit_usd = 1e9 WHERE id = $1`, [
          C_A1,
        ]),
        "subirse el crédito",
      );
      assertBlocked(
        await attempt(c, `UPDATE public.products SET description = 'x'`),
        "editar productos",
      );
    }));

  it("admin no puede crear ni tocar owners; el owner sí", () =>
    withTenants(async (c) => {
      await as(c, U_ADMIN_A);
      assertBlocked(
        await attempt(
          c,
          `INSERT INTO public.org_members (org_id, user_id, role) VALUES ($1, $2, 'owner')`,
          [ORG_A, U_NOBODY],
        ),
        "crear owner",
      );
      assertBlocked(
        await attempt(c, `UPDATE public.org_members SET role = 'admin' WHERE user_id = $1`, [
          U_OWNER_A,
        ]),
        "degradar al owner",
      );
      assertBlocked(
        await attempt(c, `DELETE FROM public.org_members WHERE user_id = $1`, [U_OWNER_A]),
        "expulsar al owner",
      );
      assertBlocked(
        await attempt(c, `UPDATE public.org_members SET role = 'owner' WHERE user_id = $1`, [
          U_ADMIN_A,
        ]),
        "autopromoverse a owner",
      );
      const staff = await attempt(
        c,
        `INSERT INTO public.org_members (org_id, user_id, role) VALUES ($1, $2, 'staff')`,
        [ORG_A, U_NOBODY],
      );
      assert.equal(staff.rowCount, 1, "el admin sí puede añadir personal");

      await as(c, U_OWNER_A);
      const owner = await attempt(
        c,
        `UPDATE public.org_members SET role = 'owner' WHERE user_id = $1`,
        [U_NOBODY],
      );
      assert.equal(owner.rowCount, 1, "el owner sí puede promover");
    }));

  it("admin: gestiona listas de precio y asigna lista a un cliente", () =>
    withTenants(async (c) => {
      await as(c, U_ADMIN_A);
      const created = await attempt(
        c,
        `INSERT INTO public.price_lists (org_id, code, name) VALUES ($1, 'L3', 'Lista 3')`,
        [ORG_A],
      );
      assert.equal(created.rowCount, 1);
      const assigned = await attempt(
        c,
        `UPDATE public.b2b_customers SET price_list_id = $2 WHERE id = $1`,
        [C_A2, PL_A1],
      );
      assert.equal(assigned.rowCount, 1);
      const desc = await attempt(
        c,
        `UPDATE public.products SET description = 'nueva' WHERE id = $1`,
        [P_A_ACTIVE],
      );
      assert.equal(desc.rowCount, 1);
      // pero no los datos que pertenecen al ERP
      assertDenied(
        await attempt(c, `UPDATE public.products SET price_usd = 0 WHERE id = $1`, [P_A_ACTIVE]),
        "cambiar precio del ERP",
      );
      assertDenied(
        await attempt(c, `UPDATE public.web_orders SET total_usd = 0 WHERE id = $1`, [O_A1]),
        "cambiar total de un pedido",
      );
    }));
});

describe("tramos de precio por volumen (Fase 10)", () => {
  const INSERT_TIER = `INSERT INTO public.product_price_tiers (org_id, product_id, price_list_id, min_quantity, price_usd) VALUES ($1, $2, $3, $4, $5)`;

  it("admin: crea, edita y borra tramos de su organización", () =>
    withTenants(async (c) => {
      await as(c, U_ADMIN_A);
      const created = await attempt(c, INSERT_TIER, [ORG_A, P_A_ACTIVE, PL_A2, 100, 7]);
      assert.equal(created.rowCount, 1);
      const edited = await attempt(
        c,
        `UPDATE public.product_price_tiers SET price_usd = 6.9 WHERE price_list_id = $1 AND min_quantity = 100`,
        [PL_A2],
      );
      assert.equal(edited.rowCount, 1);
      const removed = await attempt(
        c,
        `DELETE FROM public.product_price_tiers WHERE price_list_id = $1 AND min_quantity = 100`,
        [PL_A2],
      );
      assert.equal(removed.rowCount, 1);
    }));

  it("el personal (staff) ve todos los tramos de A pero no los gestiona", () =>
    withTenants(async (c) => {
      await as(c, U_STAFF_A);
      const all = await attempt(c, `SELECT org_id FROM public.product_price_tiers`);
      assert.equal(all.rowCount, 3);
      assert.ok(all.rows.every((r) => r.org_id === ORG_A));
      assertBlocked(await attempt(c, INSERT_TIER, [ORG_A, P_A_ACTIVE, PL_A1, 100, 7]), "staff crea");
      assertBlocked(
        await attempt(c, `UPDATE public.product_price_tiers SET price_usd = 0`),
        "staff edita",
      );
      assertBlocked(await attempt(c, `DELETE FROM public.product_price_tiers`), "staff borra");
    }));

  it("el comprador no puede crear, editar ni borrar tramos", () =>
    withTenants(async (c) => {
      await as(c, U_CUST_A1);
      assertBlocked(await attempt(c, INSERT_TIER, [ORG_A, P_A_ACTIVE, PL_A2, 100, 1]), "crea");
      assertBlocked(
        await attempt(c, `UPDATE public.product_price_tiers SET price_usd = 0`),
        "edita",
      );
      assertBlocked(await attempt(c, `DELETE FROM public.product_price_tiers`), "borra");
    }));

  it("un comprador sin lista asignada no ve ningún tramo", () =>
    withTenants(async (c) => {
      await c.query(`UPDATE public.b2b_customers SET price_list_id = NULL WHERE id = $1`, [C_A1]);
      await as(c, U_CUST_A1);
      assert.equal((await attempt(c, `SELECT 1 FROM public.product_price_tiers`)).rowCount, 0);
    }));

  it("restricciones: cantidad mínima positiva, precio no negativo y un tramo por umbral", () =>
    withTenants(async (c) => {
      await as(c, U_ADMIN_A);
      for (const [label, qty, price] of [
        ["cantidad 0", 0, 1],
        ["cantidad negativa", -5, 1],
        ["precio negativo", 5, -1],
      ]) {
        const r = await attempt(c, INSERT_TIER, [ORG_A, P_A_ACTIVE, PL_A2, qty, price]);
        assert.equal(r.error?.code, "23514", label);
      }
      const dup = await attempt(c, INSERT_TIER, [ORG_A, P_A_ACTIVE, PL_A2, 10, 5]);
      assert.equal(dup.error?.code, "23505", "mismo umbral en la misma lista y producto");
      // el mismo umbral en otra lista sí es válido
      const other = await attempt(c, INSERT_TIER, [ORG_A, P_A_ACTIVE, PL_A1, 20, 5]);
      assert.equal(other.rowCount, 1);
    }));

  it("borrar un producto o una lista se lleva sus tramos", () =>
    withTenants(async (c) => {
      await c.query(`UPDATE public.b2b_customers SET price_list_id = NULL WHERE price_list_id = $1`, [
        PL_A2,
      ]);
      await c.query(`DELETE FROM public.price_lists WHERE id = $1`, [PL_A2]);
      const afterList = await c.query(
        `SELECT count(*)::int AS n FROM public.product_price_tiers WHERE price_list_id = $1`,
        [PL_A2],
      );
      assert.equal(afterList.rows[0].n, 0);
      await c.query(`DELETE FROM public.products WHERE id = $1`, [P_A_ACTIVE]);
      const afterProduct = await c.query(
        `SELECT count(*)::int AS n FROM public.product_price_tiers WHERE product_id = $1`,
        [P_A_ACTIVE],
      );
      assert.equal(afterProduct.rows[0].n, 0);
    }));
});

describe("releases del agente (Fase 11)", () => {
  const seedRelease = (c, version, active) =>
    c.query(
      `INSERT INTO public.agent_releases (version, platform, url, sha256, size_bytes, signature, is_active)
       VALUES ($1, 'rlstest-amd64', 'https://x.example.com/a.exe', $2, 10, $3, $4)`,
      [version, "a".repeat(64), "A".repeat(86) + "==", active],
    );

  it("un usuario autenticado ve versión y notas de las activas, pero no URL, hash ni firma", () =>
    withTenants(async (c) => {
      await seedRelease(c, "9.0.0", true);
      await seedRelease(c, "9.0.1", false);
      await as(c, U_CUST_A1);
      const ok = await attempt(
        c,
        `SELECT version FROM public.agent_releases WHERE platform = 'rlstest-amd64'`,
      );
      assert.deepEqual(
        ok.rows.map((r) => r.version),
        ["9.0.0"],
        "solo la activa",
      );
      for (const col of ["url", "sha256", "signature", "size_bytes"]) {
        assertDenied(
          await attempt(c, `SELECT ${col} FROM public.agent_releases`),
          `leer ${col}`,
        );
      }
    }));

  it("nadie escribe releases desde la API de usuarios", () =>
    withTenants(async (c) => {
      for (const u of [U_OWNER_A, U_ADMIN_A, U_STAFF_A, U_CUST_A1]) {
        await as(c, u);
        assertDenied(
          await attempt(
            c,
            `INSERT INTO public.agent_releases (version, platform, url, sha256, size_bytes, signature)
             VALUES ('9.9.9', 'rlstest-amd64', 'https://x.example.com/a.exe', $1, 10, $2)`,
            ["a".repeat(64), "A".repeat(86) + "=="],
          ),
          `insert como ${u}`,
        );
        assertDenied(
          await attempt(c, `UPDATE public.agent_releases SET is_active = false`),
          `update como ${u}`,
        );
        assertDenied(await attempt(c, `DELETE FROM public.agent_releases`), `delete como ${u}`);
      }
    }));

  it("anon no lee releases", () =>
    withTenants(async (c) => {
      await as(c, null);
      assertDenied(await attempt(c, `SELECT version FROM public.agent_releases`), "anon");
    }));

  it("la nota de actualización de la organización la ve su personal y nadie más la escribe", () =>
    withTenants(async (c) => {
      await c.query(`UPDATE public.organizations SET agent_update_note = 'nota A' WHERE id = $1`, [
        ORG_A,
      ]);
      await as(c, U_STAFF_A);
      const own = await attempt(c, `SELECT agent_update_note FROM public.organizations`);
      assert.deepEqual(own.rows, [{ agent_update_note: "nota A" }]);
      assertDenied(
        await attempt(c, `UPDATE public.organizations SET agent_update_note = 'x' WHERE id = $1`, [
          ORG_A,
        ]),
        "escribir la nota",
      );
      await as(c, U_OWNER_B);
      const other = await attempt(c, `SELECT agent_update_note FROM public.organizations`);
      assert.deepEqual(other.rows, [{ agent_update_note: null }], "B no ve la nota de A");
    }));
});

describe("vista catalog_categories", () => {
  const withCategories = async (c) => {
    await c.query(
      `UPDATE public.products
          SET category = CASE id WHEN $1 THEN 'Alimentos' WHEN $2 THEN 'Inactiva' ELSE 'Ferretería' END`,
      [P_A_ACTIVE, P_A_INACTIVE],
    );
  };
  const SELECT_VIEW = `SELECT org_id, category, product_count FROM public.catalog_categories`;

  it("cuenta solo productos activos de la propia organización (comprador y personal)", () =>
    withTenants(async (c) => {
      await withCategories(c);
      for (const user of [U_CUST_A1, U_STAFF_A, U_OWNER_A]) {
        await as(c, user);
        const r = await attempt(c, SELECT_VIEW);
        assert.deepEqual(
          r.rows.map((row) => [row.org_id, row.category, row.product_count]),
          [[ORG_A, "Alimentos", 1]],
          `usuario ${user}`,
        );
      }
      await as(c, U_CUST_B);
      const b = await attempt(c, SELECT_VIEW);
      assert.deepEqual(b.rows.map((row) => [row.org_id, row.category]), [[ORG_B, "Ferretería"]]);
    }));

  it("un autenticado sin membresía no ve categorías y la vista no admite escrituras", () =>
    withTenants(async (c) => {
      await withCategories(c);
      await as(c, U_NOBODY);
      assert.equal((await attempt(c, SELECT_VIEW)).rowCount, 0);
      await as(c, U_OWNER_A);
      const write = await attempt(c, `UPDATE public.catalog_categories SET category = 'x'`);
      // 55000: la vista agregada no es actualizable; 42501: sin permiso. Ambas son rechazos.
      assert.ok(["42501", "55000"].includes(write.error?.code), "la vista no admite escrituras");
    }));
});

describe("solicitudes de acceso de compradores", () => {
  const REQUEST = `SELECT * FROM public.request_customer_access($1, $2, $3)`;
  const APPROVE = `SELECT * FROM public.approve_access_request($1, $2)`;
  const REJECT = `SELECT * FROM public.reject_access_request($1, $2)`;

  /** Usuario autenticado nuevo, sin membresías. Se crea como superusuario (no como `authenticated`). */
  async function newUser(c, n) {
    await c.query("RESET ROLE");
    const uid = id(500 + n);
    await c.query(
      `INSERT INTO auth.users (id, aud, role, email) VALUES ($1, 'authenticated', 'authenticated', $2)`,
      [uid, `${uid}@test.local`],
    );
    return uid;
  }

  /** La solicitud queda como la verá el administrador (se crea como el usuario y se vuelve a `as`). */
  async function request(c, user, slug = "org-a", taxId = "J-1", name = null) {
    await as(c, user);
    const r = await attempt(c, REQUEST, [slug, taxId, name]);
    assert.ok(!r.error, `solicitud: ${r.error?.message}`);
    return r.rows[0];
  }

  const raises = (r, message) => assert.equal(r.error?.message, message, `esperaba ${message}`);
  const membership = async (c, org, user) => {
    await c.query("RESET ROLE");
    const r = await c.query(
      `SELECT role, customer_id FROM public.org_members WHERE org_id = $1 AND user_id = $2`,
      [org, user],
    );
    return r.rows[0] ?? null;
  };

  it("anon no puede leer la tabla ni ejecutar las funciones", () =>
    withTenants(async (c) => {
      await as(c, null);
      assertDenied(await attempt(c, `SELECT 1 FROM public.customer_access_requests`), "select");
      assertDenied(await attempt(c, REQUEST, ["org-a", "J-1", null]), "request");
      assertDenied(await attempt(c, APPROVE, [id(1), null]), "approve");
      assertDenied(await attempt(c, REJECT, [id(1), null]), "reject");
    }));

  it("pedir acceso crea una solicitud pendiente a nombre del usuario autenticado", () =>
    withTenants(async (c) => {
      const row = await request(c, U_NOBODY, "ORG-A ", " j-1 ", " Mi Bodega ");
      assert.equal(row.status, "pending");
      assert.equal(row.org_id, ORG_A);
      assert.equal(row.user_id, U_NOBODY);
      assert.equal(row.email, `${U_NOBODY}@test.local`);
      assert.equal(row.tax_id, "j-1");
      assert.equal(row.business_name, "Mi Bodega");
      assert.equal(row.customer_id, null);
      assert.equal(await membership(c, ORG_A, U_NOBODY), null, "aún no es miembro");
    }));

  it("quién ve la solicitud: el solicitante y los admins de esa empresa, nadie más", () =>
    withTenants(async (c) => {
      await request(c, U_NOBODY);
      const count = async (user) => {
        await as(c, user);
        return (await attempt(c, `SELECT id FROM public.customer_access_requests`)).rowCount;
      };
      assert.equal(await count(U_NOBODY), 1);
      assert.equal(await count(U_OWNER_A), 1);
      assert.equal(await count(U_ADMIN_A), 1);
      assert.equal(await count(U_STAFF_A), 0, "el personal no administra accesos");
      assert.equal(await count(U_CUST_A1), 0);
      assert.equal(await count(U_OWNER_B), 0, "otra empresa no la ve");
      assert.equal(await count(U_CUST_B), 0);
    }));

  it("no se puede escribir en la tabla directamente (ni el solicitante ni un admin)", () =>
    withTenants(async (c) => {
      const row = await request(c, U_NOBODY);
      for (const user of [U_NOBODY, U_OWNER_A]) {
        await as(c, user);
        assertDenied(
          await attempt(
            c,
            `INSERT INTO public.customer_access_requests (org_id, user_id, email, org_name, tax_id) VALUES ($1, $2, 'x@x', 'X', 'J-9')`,
            [ORG_A, user],
          ),
          "insert",
        );
        assertDenied(
          await attempt(c, `UPDATE public.customer_access_requests SET status = 'approved'`),
          "update",
        );
        assertDenied(await attempt(c, `DELETE FROM public.customer_access_requests`), "delete");
      }
      await c.query("RESET ROLE");
      const r = await c.query(`SELECT status FROM public.customer_access_requests WHERE id = $1`, [
        row.id,
      ]);
      assert.equal(r.rows[0].status, "pending");
    }));

  it("valida la entrada: empresa inexistente o inactiva, RIF vacío, ya es miembro", () =>
    withTenants(async (c) => {
      await as(c, U_NOBODY);
      raises(await attempt(c, REQUEST, ["no-existe", "J-1", null]), "org_not_found");
      raises(await attempt(c, REQUEST, [null, "J-1", null]), "org_not_found");
      raises(await attempt(c, REQUEST, ["org-a", "   ", null]), "invalid_tax_id");
      raises(await attempt(c, REQUEST, ["org-a", "---", null]), "invalid_tax_id");
      raises(await attempt(c, REQUEST, ["org-a", "J".repeat(41), null]), "invalid_tax_id");
      await as(c, U_CUST_A1);
      raises(await attempt(c, REQUEST, ["org-a", "J-1", null]), "already_member");
      await as(c, U_STAFF_A);
      raises(await attempt(c, REQUEST, ["org-a", "J-1", null]), "already_member");

      await c.query("RESET ROLE");
      await c.query(`UPDATE public.organizations SET is_active = false WHERE id = $1`, [ORG_A]);
      await as(c, U_NOBODY);
      raises(await attempt(c, REQUEST, ["org-a", "J-1", null]), "org_not_found");
    }));

  it("pedir de nuevo actualiza la misma solicitud (no la duplica)", () =>
    withTenants(async (c) => {
      const first = await request(c, U_NOBODY, "org-a", "J-1");
      const second = await request(c, U_NOBODY, "org-a", "J-2", "Otro nombre");
      assert.equal(second.id, first.id);
      assert.equal(second.tax_id, "J-2");
      await c.query("RESET ROLE");
      const n = await c.query(
        `SELECT count(*)::int AS n FROM public.customer_access_requests WHERE user_id = $1`,
        [U_NOBODY],
      );
      assert.equal(n.rows[0].n, 1);
    }));

  it("aprobar ata al comprador al cliente con el mismo RIF y le da acceso solo a lo suyo", () =>
    withTenants(async (c) => {
      const row = await request(c, U_NOBODY, "org-a", "j 1"); // el cliente A1 tiene "J-1"
      await as(c, U_NOBODY);
      assert.equal((await attempt(c, `SELECT 1 FROM public.products`)).rowCount, 0, "antes: nada");

      await as(c, U_ADMIN_A);
      const r = await attempt(c, APPROVE, [row.id, null]);
      assert.ok(!r.error, r.error?.message);
      assert.equal(r.rows[0].status, "approved");
      assert.equal(r.rows[0].customer_id, C_A1);
      assert.equal(r.rows[0].decided_by, U_ADMIN_A);
      assert.ok(r.rows[0].decided_at);
      assert.deepEqual(await membership(c, ORG_A, U_NOBODY), { role: "customer", customer_id: C_A1 });

      // Con RLS: ve el cliente, el catálogo activo y su lista de precios, y nada de otra empresa.
      await as(c, U_NOBODY);
      assert.deepEqual(ids(await attempt(c, `SELECT id FROM public.b2b_customers`)), [C_A1]);
      assert.deepEqual(ids(await attempt(c, `SELECT id FROM public.products`)), [P_A_ACTIVE]);
      assert.deepEqual(ids(await attempt(c, `SELECT id FROM public.price_lists`)), [PL_A2]);
      assert.equal((await attempt(c, `SELECT 1 FROM public.sync_logs`)).rowCount, 0);
      const own = await attempt(c, `SELECT status FROM public.customer_access_requests`);
      assert.deepEqual(own.rows, [{ status: "approved" }]);
    }));

  it("solo un admin de la misma empresa puede aprobar o rechazar", () =>
    withTenants(async (c) => {
      const row = await request(c, U_NOBODY, "org-a", "J-1");
      for (const user of [U_STAFF_A, U_CUST_A1, U_OWNER_B, U_CUST_B, U_NOBODY]) {
        await as(c, user);
        assertDenied(await attempt(c, APPROVE, [row.id, null]), `aprobar ${user}`);
        assertDenied(await attempt(c, REJECT, [row.id, null]), `rechazar ${user}`);
      }
      // Un id que no existe responde igual que uno ajeno: no revela qué ids hay.
      await as(c, U_OWNER_B);
      assertDenied(await attempt(c, APPROVE, [id(9999), null]), "inexistente");
      assert.equal(await membership(c, ORG_A, U_NOBODY), null);
      await c.query("RESET ROLE");
      const s = await c.query(
        `SELECT status FROM public.customer_access_requests WHERE id = $1`,
        [row.id],
      );
      assert.equal(s.rows[0].status, "pending");
    }));

  it("sin RIF coincidente hay que elegir cliente; el elegido debe ser activo y de la empresa", () =>
    withTenants(async (c) => {
      const row = await request(c, U_NOBODY, "org-a", "J-777");
      await as(c, U_OWNER_A);
      raises(await attempt(c, APPROVE, [row.id, null]), "no_matching_customer");
      raises(await attempt(c, APPROVE, [row.id, C_B1]), "customer_not_found"); // de otra empresa
      raises(await attempt(c, APPROVE, [row.id, id(9999)]), "customer_not_found");
      await c.query("RESET ROLE");
      await c.query(`UPDATE public.b2b_customers SET is_active = false WHERE id = $1`, [C_A2]);
      await as(c, U_OWNER_A);
      raises(await attempt(c, APPROVE, [row.id, C_A2]), "customer_not_found"); // inactivo
      assert.equal(await membership(c, ORG_A, U_NOBODY), null, "nada quedó a medias");

      const ok = await attempt(c, APPROVE, [row.id, C_A1]);
      assert.ok(!ok.error, ok.error?.message);
      assert.deepEqual(await membership(c, ORG_A, U_NOBODY), { role: "customer", customer_id: C_A1 });
    }));

  it("dos clientes con el mismo RIF son ambiguos hasta que el admin elija", () =>
    withTenants(async (c) => {
      await c.query(
        `INSERT INTO public.b2b_customers (org_id, erp_customer_code, tax_id, business_name)
         VALUES ($1, 'C9', 'j1', 'Duplicado')`,
        [ORG_A],
      );
      const row = await request(c, U_NOBODY, "org-a", "J-1");
      await as(c, U_OWNER_A);
      raises(await attempt(c, APPROVE, [row.id, null]), "ambiguous_customer");
      assert.ok(!(await attempt(c, APPROVE, [row.id, C_A1])).error);
    }));

  it("rechazar deja la nota; una decisión no se repite; se puede volver a pedir", () =>
    withTenants(async (c) => {
      const row = await request(c, U_NOBODY, "org-a", "J-1");
      await as(c, U_ADMIN_A);
      const r = await attempt(c, REJECT, [row.id, "  RIF no coincide  "]);
      assert.equal(r.rows[0].status, "rejected");
      assert.equal(r.rows[0].decision_note, "RIF no coincide");
      assert.equal(r.rows[0].decided_by, U_ADMIN_A);
      raises(await attempt(c, APPROVE, [row.id, null]), "request_not_pending");
      raises(await attempt(c, REJECT, [row.id, null]), "request_not_pending");
      assert.equal(await membership(c, ORG_A, U_NOBODY), null);

      const again = await request(c, U_NOBODY, "org-a", "J-1");
      assert.equal(again.id, row.id);
      assert.equal(again.status, "pending");
      assert.equal(again.decision_note, null);
      assert.equal(again.decided_by, null);
    }));

  it("no se puede aprobar dos veces ni a quien ya es miembro", () =>
    withTenants(async (c) => {
      const row = await request(c, U_NOBODY, "org-a", "J-1");
      await as(c, U_OWNER_A);
      assert.ok(!(await attempt(c, APPROVE, [row.id, null])).error);
      raises(await attempt(c, APPROVE, [row.id, null]), "request_not_pending");

      // Se hizo miembro por otra vía mientras la solicitud seguía pendiente.
      const other = await newUser(c, 1);
      const pending = await request(c, other, "org-a", "J-2");
      await c.query("RESET ROLE");
      await c.query(
        `INSERT INTO public.org_members (org_id, user_id, role) VALUES ($1, $2, 'staff')`,
        [ORG_A, other],
      );
      await as(c, U_OWNER_A);
      raises(await attempt(c, APPROVE, [pending.id, null]), "already_member");
      assert.deepEqual(await membership(c, ORG_A, other), { role: "staff", customer_id: null });
    }));

  it("una solicitud pendiente no abre el catálogo y la misma persona puede pedir a dos empresas", () =>
    withTenants(async (c) => {
      await request(c, U_NOBODY, "org-a", "J-1");
      await request(c, U_NOBODY, "org-b", "J-3");
      await as(c, U_NOBODY);
      assert.equal((await attempt(c, `SELECT 1 FROM public.products`)).rowCount, 0);
      assert.equal((await attempt(c, `SELECT 1 FROM public.customer_access_requests`)).rowCount, 2);
      // El admin de B solo puede decidir sobre la suya.
      await as(c, U_OWNER_B);
      const mine = await attempt(c, `SELECT id, org_id FROM public.customer_access_requests`);
      assert.deepEqual(mine.rows.map((r) => r.org_id), [ORG_B]);
      const ok = await attempt(c, APPROVE, [mine.rows[0].id, null]);
      assert.ok(!ok.error, ok.error?.message);
      assert.deepEqual(await membership(c, ORG_B, U_NOBODY), { role: "customer", customer_id: C_B1 });
      assert.equal(await membership(c, ORG_A, U_NOBODY), null);
    }));
});

describe("panel en tiempo real", () => {
  it("la publicación de Realtime incluye productos, bitácora, pedidos y tasas, y no organizations", async () => {
    const r = await pool.query(
      `SELECT tablename FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname = 'public' ORDER BY tablename`,
    );
    const tables = r.rows.map((row) => row.tablename);
    for (const t of ["exchange_rates", "products", "sync_logs", "web_orders"]) {
      assert.ok(tables.includes(t), `${t} debe estar publicada`);
    }
    assert.ok(!tables.includes("organizations"), "organizations no se publica");
  });

  it("los miembros leen el latido del agente de su empresa; anon no; la clave sigue oculta", () =>
    withTenants(async (c) => {
      await c.query(
        `UPDATE public.organizations SET last_heartbeat_at = now(), agent_version = '1.2.3' WHERE id = $1`,
        [ORG_A],
      );
      for (const user of [U_STAFF_A, U_CUST_A1]) {
        await as(c, user);
        const r = await attempt(
          c,
          `SELECT agent_version, last_heartbeat_at IS NOT NULL AS seen FROM public.organizations`,
        );
        assert.deepEqual(r.rows, [{ agent_version: "1.2.3", seen: true }]);
      }
      await as(c, U_OWNER_B);
      const other = await attempt(c, `SELECT agent_version FROM public.organizations`);
      assert.deepEqual(other.rows, [{ agent_version: null }], "solo ve su propia empresa");
      assertDenied(await attempt(c, `SELECT api_key_hash FROM public.organizations`), "api_key_hash");
      await as(c, null);
      assertDenied(await attempt(c, `SELECT agent_version FROM public.organizations`), "anon");
    }));
});

describe("datos sensibles y tasa de cambio", () => {
  it("api_key_hash no se puede leer ni modificar desde un usuario", () =>
    withTenants(async (c) => {
      for (const u of [U_OWNER_A, U_ADMIN_A, U_STAFF_A, U_CUST_A1]) {
        await as(c, u);
        assertDenied(await attempt(c, `SELECT api_key_hash FROM public.organizations`), "select");
        assertDenied(await attempt(c, `SELECT * FROM public.organizations`), "select *");
        assertDenied(
          await attempt(c, `UPDATE public.organizations SET api_key_hash = 'robada' WHERE id = $1`, [
            ORG_A,
          ]),
          "update",
        );
        const ok = await attempt(c, `SELECT id, name, exchange_rate_bs FROM public.organizations`);
        assert.equal(ok.rowCount, 1);
      }
    }));

  it("el admin fija la tasa a su nombre y se actualiza la tasa vigente", () =>
    withTenants(async (c) => {
      await as(c, U_ADMIN_A);
      const ins = await attempt(
        c,
        `INSERT INTO public.exchange_rates (org_id, rate_bs, set_by) VALUES ($1, 55.25, $2)`,
        [ORG_A, U_ADMIN_A],
      );
      assert.equal(ins.rowCount, 1);
      const org = await attempt(c, `SELECT exchange_rate_bs FROM public.organizations`);
      assert.equal(Number(org.rows[0].exchange_rate_bs), 55.25);

      // B no se movió
      await c.query("RESET ROLE");
      const b = await c.query(`SELECT exchange_rate_bs FROM public.organizations WHERE id = $1`, [
        ORG_B,
      ]);
      assert.equal(Number(b.rows[0].exchange_rate_bs), 41);
    }));

  it("la tasa no se puede falsear: autor ajeno, origen distinto de manual, valor no positivo", () =>
    withTenants(async (c) => {
      await as(c, U_ADMIN_A);
      assertBlocked(
        await attempt(
          c,
          `INSERT INTO public.exchange_rates (org_id, rate_bs, set_by) VALUES ($1, 50, $2)`,
          [ORG_A, U_OWNER_A],
        ),
        "set_by ajeno",
      );
      assertBlocked(
        await attempt(
          c,
          `INSERT INTO public.exchange_rates (org_id, rate_bs, source, set_by) VALUES ($1, 50, 'bcv', $2)`,
          [ORG_A, U_ADMIN_A],
        ),
        "source bcv",
      );
      const neg = await attempt(
        c,
        `INSERT INTO public.exchange_rates (org_id, rate_bs, set_by) VALUES ($1, -1, $2)`,
        [ORG_A, U_ADMIN_A],
      );
      assert.equal(neg.error?.code, "23514", "CHECK rate_bs > 0");
    }));

  it("el historial de tasas es inmutable", () =>
    withTenants(async (c) => {
      await as(c, U_OWNER_A);
      assertDenied(await attempt(c, `UPDATE public.exchange_rates SET rate_bs = 1`), "update");
      assertDenied(await attempt(c, `DELETE FROM public.exchange_rates`), "delete");
    }));

  it("las funciones auxiliares y de trigger no se pueden llamar desde la API", () =>
    withTenants(async (c) => {
      await as(c, null);
      assertDenied(await attempt(c, `SELECT private.is_org_member($1)`, [ORG_A]), "anon private");
      await as(c, U_OWNER_A);
      assertDenied(await attempt(c, `SELECT public.apply_exchange_rate()`), "apply_exchange_rate");
      assertDenied(await attempt(c, `SELECT public.set_updated_at()`), "set_updated_at");
    }));
});

describe("tasa automática (BCV): configuración por organización", () => {
  const SET = `SELECT public.set_rate_auto_settings($1, $2, $3, $4)`;

  it("el administrador la configura con la función; el personal, el comprador y otra empresa, no", () =>
    withTenants(async (c) => {
      for (const u of [U_OWNER_A, U_ADMIN_A]) {
        await as(c, u);
        const r = await attempt(c, SET, [ORG_A, true, 30, false]);
        assert.ok(!r.error, `${u}: ${r.error?.message}`);
      }
      await as(c, U_ADMIN_A);
      const cfg = await attempt(
        c,
        `SELECT rate_auto_enabled AS e, rate_auto_interval_minutes AS i, rate_auto_respect_manual AS r
           FROM public.organizations`,
      );
      assert.deepEqual(cfg.rows, [{ e: true, i: 30, r: false }]);

      for (const u of [U_STAFF_A, U_CUST_A1, U_OWNER_B, U_NOBODY]) {
        await as(c, u);
        assertDenied(await attempt(c, SET, [ORG_A, false, 60, true]), `función como ${u}`);
      }
      await as(c, null);
      assertDenied(await attempt(c, SET, [ORG_A, false, 60, true]), "anon");
    }));

  it("rechaza un intervalo fuera de 15 a 1440 minutos", () =>
    withTenants(async (c) => {
      await as(c, U_ADMIN_A);
      for (const minutes of [0, 14, 1441, null]) {
        const r = await attempt(c, SET, [ORG_A, true, minutes, true]);
        assert.ok(r.error, `intervalo ${minutes} debía fallar`);
      }
    }));

  it("nadie escribe esas columnas directamente: ni el administrador", () =>
    withTenants(async (c) => {
      for (const u of [U_OWNER_A, U_ADMIN_A, U_STAFF_A]) {
        await as(c, u);
        for (const col of [
          "rate_auto_enabled = true",
          "rate_auto_interval_minutes = 15",
          "rate_auto_respect_manual = false",
          "rate_auto_status = 'ok'",
          "rate_auto_checked_at = now()",
        ]) {
          assertDenied(
            await attempt(c, `UPDATE public.organizations SET ${col} WHERE id = $1`, [ORG_A]),
            `${u} ${col}`,
          );
        }
      }
    }));

  it("los miembros leen el estado de su empresa y no el de otra", () =>
    withTenants(async (c) => {
      await c.query(
        `UPDATE public.organizations SET rate_auto_status = 'source_failed', rate_auto_detail = 'x' WHERE id = $1`,
        [ORG_A],
      );
      for (const u of [U_STAFF_A, U_CUST_A1]) {
        await as(c, u);
        const r = await attempt(c, `SELECT rate_auto_status AS s FROM public.organizations`);
        assert.deepEqual(r.rows, [{ s: "source_failed" }]);
      }
      await as(c, U_OWNER_B);
      const other = await attempt(c, `SELECT rate_auto_status AS s FROM public.organizations`);
      assert.deepEqual(other.rows, [{ s: null }], "solo ve su propia empresa");
      await as(c, null);
      assertDenied(await attempt(c, `SELECT rate_auto_status FROM public.organizations`), "anon");
    }));
});

describe("service_role (control: es lo que usa la API de ingesta)", () => {
  it("ve ambos tenants, lo que demuestra que las pruebas anteriores no son vacuas", () =>
    withTenants(async (c) => {
      await c.query("RESET ROLE");
      await c.query("SET LOCAL ROLE service_role");
      const r = await attempt(
        c,
        `SELECT DISTINCT org_id FROM public.products WHERE org_id IN ($1, $2)`,
        [ORG_A, ORG_B],
      );
      assert.deepEqual(ids(r), [ORG_A, ORG_B]);
    }));
});

// ---------------------------------------------------------------------------
// Auditoría estructural (tarea 8.5): guardas para que una migración futura no deje un hueco sin que
// ninguna prueba lo note. Miran el catálogo de Postgres, no datos.
// ---------------------------------------------------------------------------
describe("notificaciones por WhatsApp (Fase 14)", () => {
  const PHONE = "+584141234567";
  const PHONE2 = "+584149876543";
  const enable = (c, org = ORG_A) =>
    c.query(
      `INSERT INTO public.notification_settings (org_id, enabled) VALUES ($1, true)
         ON CONFLICT (org_id) DO UPDATE SET enabled = true`,
      [org],
    );
  const events = async (c, org = ORG_A) => {
    await c.query("RESET ROLE");
    return (
      await c.query(`SELECT type, ref, payload FROM public.notification_events WHERE org_id = $1 ORDER BY id`, [org])
    ).rows;
  };

  it("anon no lee ni escribe nada de esto", () =>
    withTenants(async (c) => {
      await as(c, null);
      for (const t of [
        "notification_settings",
        "notification_templates",
        "notification_recipients",
        "notification_events",
        "notification_outbox",
      ]) {
        assertDenied(await attempt(c, `SELECT count(*) FROM public.${t}`), t);
      }
      assertDenied(await attempt(c, `SELECT public.retry_notification($1)`, [id(1)]), "retry");
    }));

  it("los eventos no se leen ni se escriben desde la API de usuarios, tampoco por un administrador", () =>
    withTenants(async (c) => {
      for (const u of [U_OWNER_A, U_ADMIN_A, U_STAFF_A, U_CUST_A1]) {
        await as(c, u);
        assertDenied(await attempt(c, `SELECT id FROM public.notification_events`), `leer eventos como ${u}`);
        assertDenied(
          await attempt(c, `INSERT INTO public.notification_events (org_id, type, ref) VALUES ($1, 'order_received', 'x')`, [ORG_A]),
          `escribir eventos como ${u}`,
        );
      }
    }));

  describe("ajustes y plantillas", () => {
    it("el personal los ve, solo el administrador los cambia, y cada organización ve lo suyo", () =>
      withTenants(async (c) => {
        await enable(c, ORG_A);
        await c.query(`INSERT INTO public.notification_settings (org_id, enabled) VALUES ($1, false)`, [ORG_B]);
        await c.query(
          `INSERT INTO public.notification_templates (org_id, template_key, template_name, language)
           VALUES ($1, 'order_synced_customer', 'mi_plantilla', 'es')`,
          [ORG_A],
        );
        await as(c, U_STAFF_A);
        assert.equal((await attempt(c, `SELECT org_id FROM public.notification_settings`)).rowCount, 1);
        assert.equal((await attempt(c, `SELECT 1 FROM public.notification_templates`)).rowCount, 1);
        assertBlocked(await attempt(c, `UPDATE public.notification_settings SET enabled = false`), "staff cambia ajustes");
        assertBlocked(await attempt(c, `UPDATE public.notification_templates SET template_name = 'x'`), "staff cambia plantillas");
        await as(c, U_CUST_A1);
        assert.equal((await attempt(c, `SELECT 1 FROM public.notification_settings`)).rowCount, 0, "el comprador no los ve");
        assert.equal((await attempt(c, `SELECT 1 FROM public.notification_templates`)).rowCount, 0);

        await as(c, U_ADMIN_A);
        const up = await attempt(c, `UPDATE public.notification_settings SET enabled = false WHERE org_id = $1`, [ORG_A]);
        assert.equal(up.rowCount, 1);
        await attempt(c, `UPDATE public.notification_settings SET enabled = true WHERE org_id = $1`, [ORG_A]);
        const ins = await attempt(
          c,
          `INSERT INTO public.notification_templates (org_id, template_key, template_name, language)
           VALUES ($1, 'agent_offline_staff', 'otra_plantilla', 'es_ES')`,
          [ORG_A],
        );
        assert.ok(!ins.error, ins.error?.message);
        assertBlocked(
          await attempt(
            c,
            `INSERT INTO public.notification_templates (org_id, template_key, template_name, language) VALUES ($1, 'order_synced_customer', 'x', 'es')`,
            [ORG_B],
          ),
          "escribir en otra organización",
        );
        // Otra organización no ve lo de A.
        await as(c, U_OWNER_B);
        assert.deepEqual(
          (await attempt(c, `SELECT org_id FROM public.notification_settings`)).rows.map((r) => r.org_id),
          [ORG_B],
        );
      }));

    it("las plantillas validan clave, nombre e idioma", () =>
      withTenants(async (c) => {
        await as(c, U_ADMIN_A);
        const base = (key, name, lang) =>
          attempt(
            c,
            `INSERT INTO public.notification_templates (org_id, template_key, template_name, language) VALUES ($1, $2, $3, $4)`,
            [ORG_A, key, name, lang],
          );
        for (const [k, n, l] of [
          ["inventada", "ok", "es"],
          ["order_synced_customer", "Con Mayúsculas", "es"],
          ["order_synced_customer", "con-guion", "es"],
          ["order_synced_customer", "ok", "español"],
        ]) {
          assert.equal((await base(k, n, l)).error?.code, "23514", `${k}/${n}/${l}`);
        }
      }));
  });

  describe("destinatarios y consentimiento", () => {
    const staffInsert = (c, phone = PHONE, extra = "") =>
      attempt(
        c,
        `INSERT INTO public.notification_recipients (org_id, kind, label, phone, consent_source) VALUES ($1, 'staff', 'Gerente', $2, 'admin') ${extra}`,
        [ORG_A, phone],
      );
    const buyerInsert = (c, user = U_CUST_A1, customer = C_A1, phone = PHONE) =>
      attempt(
        c,
        `INSERT INTO public.notification_recipients (org_id, kind, user_id, customer_id, phone, consent_source)
         VALUES ($1, 'customer', $2, $3, $4, 'customer_web')`,
        [ORG_A, user, customer, phone],
      );

    it("el administrador registra al personal; el personal raso, el comprador y otras organizaciones no", () =>
      withTenants(async (c) => {
        await as(c, U_ADMIN_A);
        const ok = await staffInsert(c);
        assert.ok(!ok.error, ok.error?.message);
        await as(c, U_STAFF_A);
        assertBlocked(await staffInsert(c, PHONE2), "staff raso");
        assert.equal((await attempt(c, `SELECT 1 FROM public.notification_recipients`)).rowCount, 0, "el personal raso tampoco los ve");
        await as(c, U_CUST_A1);
        assertBlocked(await staffInsert(c, PHONE2), "comprador registrando personal");
        await as(c, U_OWNER_B);
        assertBlocked(await staffInsert(c, PHONE2), "otra organización");
        assert.equal((await attempt(c, `SELECT 1 FROM public.notification_recipients`)).rowCount, 0, "B no ve los de A");
      }));

    it("el teléfono debe ser E.164 y no se repite", () =>
      withTenants(async (c) => {
        await as(c, U_ADMIN_A);
        for (const bad of ["04141234567", "+0584141234567", "+58414", "584141234567", "+58 414 1234567", "+58;drop"]) {
          assert.equal((await staffInsert(c, bad)).error?.code, "23514", bad);
        }
        assert.ok(!(await staffInsert(c, PHONE)).error);
        assert.equal((await staffInsert(c, PHONE)).error?.code, "23505", "mismo teléfono dos veces");
      }));

    it("el administrador no puede dar de alta a un comprador ni falsear el origen del consentimiento", () =>
      withTenants(async (c) => {
        await as(c, U_ADMIN_A);
        assertBlocked(await buyerInsert(c), "alta de comprador por el admin");
        assertBlocked(
          await attempt(
            c,
            `INSERT INTO public.notification_recipients (org_id, kind, phone, consent_source) VALUES ($1, 'staff', $2, 'customer_web')`,
            [ORG_A, PHONE],
          ),
          "personal con origen customer_web",
        );
      }));

    it("el comprador gestiona solo su fila: la crea, la ve, la cambia y retira su consentimiento", () =>
      withTenants(async (c) => {
        await as(c, U_CUST_A1);
        const created = await buyerInsert(c);
        assert.ok(!created.error, created.error?.message);
        assert.deepEqual(
          (await attempt(c, `SELECT kind, phone, consent_source FROM public.notification_recipients`)).rows,
          [{ kind: "customer", phone: PHONE, consent_source: "customer_web" }],
        );
        // Cambia de teléfono y luego retira el consentimiento: queda constancia (no se borra).
        const upd = await attempt(c, `UPDATE public.notification_recipients SET phone = $1`, [PHONE2]);
        assert.equal(upd.rowCount, 1);
        const rev = await attempt(c, `UPDATE public.notification_recipients SET revoked_at = now()`);
        assert.equal(rev.rowCount, 1);
        // No puede pasarse a otro cliente ni a otro usuario.
        assertBlocked(await attempt(c, `UPDATE public.notification_recipients SET customer_id = $1`, [C_A2]), "cambiar de cliente");
        assertBlocked(await attempt(c, `UPDATE public.notification_recipients SET user_id = $1`, [U_STAFF_A]), "cambiar de usuario");
        assertBlocked(await attempt(c, `UPDATE public.notification_recipients SET kind = 'staff', customer_id = NULL, user_id = NULL`), "volverse personal");
      }));

    it("el comprador no puede registrar a otro cliente, a otro usuario ni a otra organización, ni fingir un rol", () =>
      withTenants(async (c) => {
        await as(c, U_CUST_A1);
        assertBlocked(await buyerInsert(c, U_CUST_A1, C_A2), "a nombre de otro cliente");
        assertBlocked(await buyerInsert(c, U_STAFF_A, C_A1), "a nombre de otro usuario");
        assertBlocked(
          await attempt(
            c,
            `INSERT INTO public.notification_recipients (org_id, kind, user_id, customer_id, phone, consent_source)
             VALUES ($1, 'customer', $2, $3, $4, 'customer_web')`,
            [ORG_B, U_CUST_A1, C_B1, PHONE],
          ),
          "en otra organización",
        );
        assertBlocked(
          await attempt(
            c,
            `INSERT INTO public.notification_recipients (org_id, kind, user_id, customer_id, phone, consent_source)
             VALUES ($1, 'customer', $2, $3, $4, 'admin')`,
            [ORG_A, U_CUST_A1, C_A1, PHONE],
          ),
          "con origen admin",
        );
        // Un solo teléfono por comprador.
        assert.ok(!(await buyerInsert(c)).error);
        assert.equal((await buyerInsert(c, U_CUST_A1, C_A1, PHONE2)).error?.code, "23505", "segundo teléfono del mismo comprador");
      }));

    it("el administrador ve los compradores de su organización y puede borrarlos, pero no editarlos; otros compradores no los ven", () =>
      withTenants(async (c) => {
        await as(c, U_CUST_A1);
        assert.ok(!(await buyerInsert(c)).error);
        await as(c, U_ADMIN_A);
        assert.equal((await attempt(c, `SELECT 1 FROM public.notification_recipients WHERE kind = 'customer'`)).rowCount, 1);
        assertBlocked(await attempt(c, `UPDATE public.notification_recipients SET phone = $1 WHERE kind = 'customer'`, [PHONE2]), "el admin edita a un comprador");
        await as(c, U_OWNER_B);
        assert.equal((await attempt(c, `SELECT 1 FROM public.notification_recipients`)).rowCount, 0);
        assertBlocked(await attempt(c, `DELETE FROM public.notification_recipients`), "otra organización borra");
        await as(c, U_ADMIN_A);
        assert.equal((await attempt(c, `DELETE FROM public.notification_recipients WHERE kind = 'customer'`)).rowCount, 1);
      }));

    it("el comprador sin organización o de otra no puede registrar nada", () =>
      withTenants(async (c) => {
        await as(c, U_NOBODY);
        assertBlocked(await buyerInsert(c, U_NOBODY, C_A1), "usuario sin membresía");
        await as(c, U_CUST_B);
        assertBlocked(await buyerInsert(c, U_CUST_B, C_B1), "comprador de otra organización registrando en A");
      }));
  });

  describe("cola de envíos", () => {
    async function seedOutbox(c, status = "failed", org = ORG_A) {
      await c.query("RESET ROLE");
      const ev = await c.query(
        `INSERT INTO public.notification_events (org_id, type, ref) VALUES ($1, 'order_received', $2) RETURNING id`,
        [org, `t-${Math.random()}`],
      );
      const r = await c.query(
        `INSERT INTO public.notification_outbox (org_id, event_id, template_key, recipient_kind, phone, template_name, language, params, status, attempts, expires_at, last_error)
         VALUES ($1, $2, 'order_received_staff', 'staff', $3, 'plantilla', 'es', '["a","b","c"]', $4, 5, now() - interval '1 minute', 'falló') RETURNING id`,
        [org, ev.rows[0].id, PHONE, status],
      );
      return r.rows[0].id;
    }

    it("solo el administrador de la organización lee la cola, y nadie la escribe", () =>
      withTenants(async (c) => {
        const mine = await seedOutbox(c);
        await seedOutbox(c, "sent", ORG_B);
        for (const [u, n] of [[U_OWNER_A, 1], [U_ADMIN_A, 1], [U_STAFF_A, 0], [U_CUST_A1, 0], [U_NOBODY, 0], [U_OWNER_B, 1]]) {
          await as(c, u);
          assert.equal((await attempt(c, `SELECT 1 FROM public.notification_outbox`)).rowCount, n, `lectura de ${u}`);
        }
        for (const u of [U_OWNER_A, U_ADMIN_A, U_STAFF_A, U_CUST_A1]) {
          await as(c, u);
          assertDenied(await attempt(c, `UPDATE public.notification_outbox SET status = 'sent'`), `update como ${u}`);
          assertDenied(await attempt(c, `DELETE FROM public.notification_outbox`), `delete como ${u}`);
          assertDenied(
            await attempt(
              c,
              `INSERT INTO public.notification_outbox (org_id, event_id, template_key, recipient_kind, phone, template_name, language, params, expires_at)
               VALUES ($1, 1, 'x', 'staff', $2, 'p', 'es', '[]', now())`,
              [ORG_A, PHONE],
            ),
            `insert como ${u}`,
          );
        }
        assert.ok(mine);
      }));

    it("retry_notification: el administrador reencola un fallido; el resto y otras organizaciones, no", () =>
      withTenants(async (c) => {
        const failed = await seedOutbox(c, "failed");
        const sent = await seedOutbox(c, "sent");
        const other = await seedOutbox(c, "failed", ORG_B);
        for (const u of [U_STAFF_A, U_CUST_A1, U_OWNER_B]) {
          await as(c, u);
          assert.equal((await attempt(c, `SELECT public.retry_notification($1)`, [failed])).error?.message, "not_found", `como ${u}`);
        }
        await as(c, U_ADMIN_A);
        assert.equal((await attempt(c, `SELECT public.retry_notification($1)`, [sent])).error?.message, "not_retryable");
        assert.equal((await attempt(c, `SELECT public.retry_notification($1)`, [other])).error?.message, "not_found");
        const ok = await attempt(c, `SELECT * FROM public.retry_notification($1)`, [failed]);
        assert.ok(!ok.error, ok.error?.message);
        assert.equal(ok.rows[0].status, "pending");
        assert.equal(ok.rows[0].attempts, 0);
        assert.equal(ok.rows[0].last_error, null);
        assert.ok(new Date(ok.rows[0].expires_at) > new Date(), "se extiende la caducidad para que tenga tiempo de salir");
      }));

    it("una sola vez: el mismo evento, plantilla y teléfono no se encola dos veces", () =>
      withTenants(async (c) => {
        await c.query("RESET ROLE");
        const ev = (await c.query(`INSERT INTO public.notification_events (org_id, type, ref) VALUES ($1, 'order_synced', 'dup') RETURNING id`, [ORG_A])).rows[0].id;
        const q = `INSERT INTO public.notification_outbox (org_id, event_id, template_key, recipient_kind, phone, template_name, language, params, expires_at)
                   VALUES ($1, $2, 'order_synced_customer', 'customer', $3, 'p', 'es', '[]', now() + interval '1 day')`;
        assert.ok(!(await attempt(c, q, [ORG_A, ev, PHONE])).error);
        assert.equal((await attempt(c, q, [ORG_A, ev, PHONE])).error?.code, "23505");
        assert.ok(!(await attempt(c, q, [ORG_A, ev, PHONE2])).error, "otro teléfono sí");
        assert.equal(
          (await attempt(c, `INSERT INTO public.notification_events (org_id, type, ref) VALUES ($1, 'order_synced', 'dup')`, [ORG_A])).error?.code,
          "23505",
          "el mismo hecho no genera dos eventos",
        );
      }));
  });

  describe("triggers de eventos", () => {
    it("con los avisos apagados (o sin ajustes) no se anota ningún evento", () =>
      withTenants(async (c) => {
        await c.query(`UPDATE public.web_orders SET status = 'synced_to_erp' WHERE id = $1`, [O_A1]);
        await c.query(`INSERT INTO public.web_orders (org_id, customer_id, status, total_usd, exchange_rate_used, items) VALUES ($1, $2, 'pending_sync', 5, 40, $3)`, [ORG_A, C_A1, ITEMS]);
        await c.query(`INSERT INTO public.notification_settings (org_id, enabled) VALUES ($1, false)`, [ORG_A]);
        await c.query(`UPDATE public.web_orders SET status = 'error', error_detail = 'x' WHERE id = $1`, [O_A2]);
        assert.deepEqual(await events(c), []);
      }));

    it("un pedido nuevo, su envío al ERP y su rechazo generan cada uno su evento, con los datos del pedido", () =>
      withTenants(async (c) => {
        await enable(c);
        const ins = await c.query(
          `INSERT INTO public.web_orders (org_id, customer_id, total_usd, exchange_rate_used, items) VALUES ($1, $2, 12.3, 40, $3) RETURNING id`,
          [ORG_A, C_A1, ITEMS],
        );
        const oid = ins.rows[0].id;
        await c.query(`UPDATE public.web_orders SET status = 'synced_to_erp', erp_order_reference = 'PW0000009' WHERE id = $1`, [oid]);
        // Un UPDATE que no cambia el estado no genera nada.
        await c.query(`UPDATE public.web_orders SET notes = 'hola' WHERE id = $1`, [oid]);
        await c.query(`UPDATE public.web_orders SET status = 'error', error_detail = 'SKU inexistente' WHERE id = $1`, [O_A2]);
        const ev = await events(c);
        assert.deepEqual(ev.map((e) => e.type), ["order_received", "order_synced", "order_rejected"]);
        assert.equal(ev[0].ref, oid);
        assert.equal(Number(ev[0].payload.total_usd), 12.3);
        assert.equal(ev[0].payload.customer_id, C_A1);
        assert.equal(ev[1].payload.erp_order_reference, "PW0000009");
        assert.equal(ev[2].payload.reason, "SKU inexistente");
        assert.equal(ev[2].payload.order_id, O_A2);
        assert.deepEqual(await events(c, ORG_B), [], "nada para otra organización");
      }));

    it("un pedido que falla, se reintenta y vuelve a fallar avisa las dos veces; uno enviado, una sola", () =>
      withTenants(async (c) => {
        await enable(c);
        await c.query(`UPDATE public.web_orders SET status = 'error', error_detail = 'a' WHERE id = $1`, [O_A1]);
        await c.query(`UPDATE public.web_orders SET status = 'pending_sync', error_detail = NULL WHERE id = $1`, [O_A1]);
        await c.query(`UPDATE public.web_orders SET status = 'error', error_detail = 'b' WHERE id = $1`, [O_A1]);
        await c.query(`UPDATE public.web_orders SET status = 'pending_sync', error_detail = NULL WHERE id = $1`, [O_A1]);
        await c.query(`UPDATE public.web_orders SET status = 'synced_to_erp' WHERE id = $1`, [O_A1]);
        await c.query(`UPDATE public.web_orders SET status = 'synced_to_erp' WHERE id = $1`, [O_A1]);
        assert.deepEqual((await events(c)).map((e) => e.type), ["order_rejected", "order_rejected", "order_synced"]);
      }));

    it("aprobar un acceso con teléfono y consentimiento registra al comprador y anota el evento", () =>
      withTenants(async (c) => {
        await enable(c);
        await as(c, U_NOBODY);
        const req = await attempt(c, `SELECT * FROM public.request_customer_access('org-a', 'J-1', 'Mi Bodega', $1, true)`, [PHONE]);
        assert.ok(!req.error, req.error?.message);
        assert.equal(req.rows[0].whatsapp_phone, PHONE);
        assert.ok(req.rows[0].whatsapp_consent_at);
        await as(c, U_ADMIN_A);
        const ok = await attempt(c, `SELECT * FROM public.approve_access_request($1, NULL)`, [req.rows[0].id]);
        assert.ok(!ok.error, ok.error?.message);
        await c.query("RESET ROLE");
        const rec = await c.query(`SELECT kind, user_id, customer_id, phone, consent_source, revoked_at FROM public.notification_recipients WHERE org_id = $1`, [ORG_A]);
        assert.deepEqual(rec.rows, [{ kind: "customer", user_id: U_NOBODY, customer_id: C_A1, phone: PHONE, consent_source: "access_request", revoked_at: null }]);
        const ev = await events(c);
        assert.deepEqual(ev.map((e) => e.type), ["access_approved"]);
        assert.equal(ev[0].payload.user_id, U_NOBODY);
        assert.equal(ev[0].payload.customer_id, C_A1);
      }));

    it("sin teléfono no hay destinatario; y el consentimiento se registra aunque los avisos estén apagados", () =>
      withTenants(async (c) => {
        await as(c, U_NOBODY);
        const req = await attempt(c, `SELECT * FROM public.request_customer_access('org-a', 'J-1', NULL)`);
        assert.ok(!req.error, req.error?.message);
        assert.equal(req.rows[0].whatsapp_phone, null);
        await as(c, U_ADMIN_A);
        assert.ok(!(await attempt(c, `SELECT * FROM public.approve_access_request($1, NULL)`, [req.rows[0].id])).error);
        await c.query("RESET ROLE");
        assert.equal((await c.query(`SELECT 1 FROM public.notification_recipients`)).rowCount, 0);
        assert.deepEqual(await events(c), [], "avisos apagados: ningún evento");
      }));

    it("pedir acceso con un teléfono sin consentimiento o inválido se rechaza", () =>
      withTenants(async (c) => {
        await as(c, U_NOBODY);
        const call = (phone, consent) => attempt(c, `SELECT * FROM public.request_customer_access('org-a', 'J-1', NULL, $1, $2)`, [phone, consent]);
        assert.equal((await call(PHONE, false)).error?.message, "consent_required");
        assert.equal((await call("04141234567", true)).error?.message, "invalid_phone");
        assert.equal((await call("  ", false)).error, undefined, "un teléfono vacío equivale a no dar teléfono");
      }));
  });
});

describe("auditoría estructural de seguridad", () => {
  const SCHEMAS = ["public", "private"];

  it("toda tabla de public y private tiene RLS activado", async () => {
    const { rows } = await pool.query(
      `SELECT schemaname || '.' || tablename AS t FROM pg_tables
        WHERE schemaname = ANY($1) AND NOT rowsecurity ORDER BY 1`,
      [SCHEMAS],
    );
    assert.deepEqual(rows, [], `tablas sin RLS: ${rows.map((r) => r.t).join(", ")}`);
  });

  it("toda función SECURITY DEFINER fija su search_path (si no, se puede secuestrar con un esquema propio)", async () => {
    const { rows } = await pool.query(
      `SELECT n.nspname || '.' || p.proname AS f
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = ANY($1) AND p.prosecdef
          AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%')
        ORDER BY 1`,
      [SCHEMAS],
    );
    assert.deepEqual(rows, [], `SECURITY DEFINER sin search_path: ${rows.map((r) => r.f).join(", ")}`);
  });

  it("anon no tiene ningún privilegio sobre tablas, columnas ni funciones", async () => {
    const tables = await pool.query(
      `SELECT table_schema || '.' || table_name AS o, privilege_type AS p
         FROM information_schema.role_table_grants WHERE grantee = 'anon' AND table_schema = ANY($1)`,
      [SCHEMAS],
    );
    const columns = await pool.query(
      `SELECT table_schema || '.' || table_name || '.' || column_name AS o, privilege_type AS p
         FROM information_schema.column_privileges WHERE grantee = 'anon' AND table_schema = ANY($1)`,
      [SCHEMAS],
    );
    const functions = await pool.query(
      `SELECT n.nspname || '.' || p.proname AS o, 'EXECUTE' AS p
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = ANY($1) AND p.prokind = 'f' AND has_function_privilege('anon', p.oid, 'EXECUTE')`,
      [SCHEMAS],
    );
    const all = [...tables.rows, ...columns.rows, ...functions.rows];
    assert.deepEqual(all, [], `anon puede: ${all.map((r) => `${r.p} ${r.o}`).join(", ")}`);
  });

  it("authenticated no puede leer ni escribir las columnas secretas de organizations", async () => {
    const { rows } = await pool.query(
      `SELECT column_name AS c, privilege_type AS p FROM information_schema.column_privileges
        WHERE grantee = 'authenticated' AND table_schema = 'public' AND table_name = 'organizations'
          AND column_name IN ('api_key_hash', 'api_key_hash_previous', 'api_key_previous_expires_at',
                             'api_key_previous_last_used_at', 'api_key_rotated_at',
                             'agent_offline_notified_at', 'agent_offline_wa_notified_at')`,
    );
    assert.deepEqual(rows, [], "la clave del agente (hash) y el estado interno del aviso no se exponen");

    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL ROLE authenticated");
      await assert.rejects(
        c.query("SELECT api_key_hash FROM public.organizations"),
        /permission denied/i,
      );
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("las vistas de public respetan las políticas de quien consulta (security_invoker)", async () => {
    const { rows } = await pool.query(
      `SELECT c.relname AS v FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'v'
          AND NOT coalesce('security_invoker=true' = ANY (c.reloptions), false)`,
    );
    assert.deepEqual(rows, [], `vistas sin security_invoker: ${rows.map((r) => r.v).join(", ")}`);
  });
});

describe("planificador de la API (pg_cron + pg_net, Fase 16)", () => {
  it("los cuatro trabajos están programados y activos", async () => {
    const { rows } = await pool.query(
      "SELECT jobname, schedule, active FROM cron.job WHERE jobname LIKE 'erp-tick-%' ORDER BY jobname",
    );
    assert.deepEqual(rows, [
      { jobname: "erp-tick-alerts", schedule: "* * * * *", active: true },
      { jobname: "erp-tick-notifications", schedule: "10 seconds", active: true },
      { jobname: "erp-tick-rate", schedule: "* * * * *", active: true },
      { jobname: "erp-tick-whatsapp", schedule: "10 seconds", active: true },
    ]);
  });

  it("nadie salvo el propietario puede llamar a la función que hace las peticiones", async () => {
    const { rows } = await pool.query(
      `SELECT r AS role, has_function_privilege(r, 'private.call_internal_tick(text)', 'EXECUTE') AS can
         FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r`,
    );
    assert.deepEqual(
      rows.filter((r) => r.can),
      [],
      "ningún rol de la API debe poder ejecutarla",
    );
  });

  it("solo acepta los cuatro trabajos conocidos (no sirve para pedir rutas arbitrarias)", async () => {
    for (const job of ["../admin", "rate/../x", "", "RATE", "otro"]) {
      await assert.rejects(
        pool.query("SELECT private.call_internal_tick($1)", [job]),
        /trabajo desconocido/,
        `debía rechazar «${job}»`,
      );
    }
  });

  it("sin el secreto y la URL en Vault no hace nada (pila local, CI y Docker no cambian)", async () => {
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM vault.secrets WHERE name IN ('internal_tick_secret', 'internal_api_url')",
    );
    if (rows[0].n > 0) return; // un entorno con el planificador ya configurado: no se toca
    for (const job of ["rate", "alerts", "notifications", "whatsapp"]) {
      const r = await pool.query("SELECT private.call_internal_tick($1) AS id", [job]);
      assert.equal(r.rows[0].id, null);
    }
  });
});

describe("rate limiting compartido (Fase 16)", () => {
  it("la tabla de contadores no es accesible para ningún rol de la API REST", async () => {
    const { rows } = await pool.query(
      `SELECT r AS role, privilege_type AS p
         FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r
         CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) privilege_type
        WHERE has_table_privilege(r, 'private.rate_limit_hits', privilege_type)`,
    );
    assert.deepEqual(rows, []);
  });

  it("pg_cron limpia las filas vencidas", async () => {
    const { rows } = await pool.query(
      "SELECT schedule, active, command FROM cron.job WHERE jobname = 'erp-rate-limit-cleanup'",
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].active, true);
    assert.match(rows[0].command, /DELETE FROM private\.rate_limit_hits/);
  });
});

describe("mensajes entrantes de WhatsApp (Fase 18)", () => {
  const PNID_A = "910000000000001";
  const PNID_B = "910000000000002";
  const setup = async (c) => {
    await c.query(`INSERT INTO public.whatsapp_numbers (phone_number_id, org_id) VALUES ($1, $2), ($3, $4)`, [
      PNID_A,
      ORG_A,
      PNID_B,
      ORG_B,
    ]);
    await c.query(
      `INSERT INTO public.whatsapp_inbound (org_id, phone_number_id, wa_message_id, from_phone, msg_type, payload)
       VALUES ($1, $2, 'wamid.rls-1', '+584141234567', 'text', '{}')`,
      [ORG_A, PNID_A],
    );
  };

  it("anon no lee ni escribe nada de esto", () =>
    withTenants(async (c) => {
      await setup(c);
      await as(c, null);
      assertDenied(await attempt(c, `SELECT 1 FROM public.whatsapp_numbers`), "numbers");
      assertDenied(await attempt(c, `SELECT 1 FROM public.whatsapp_inbound`), "inbound");
      assertDenied(
        await attempt(c, `INSERT INTO public.whatsapp_numbers (phone_number_id, org_id) VALUES ('910000000000009', $1)`, [ORG_A]),
        "insert numbers",
      );
    }));

  it("los mensajes entrantes no se leen ni se escriben desde la API de usuarios, tampoco por el personal ni por el comprador", () =>
    withTenants(async (c) => {
      await setup(c);
      for (const u of [U_OWNER_A, U_ADMIN_A, U_STAFF_A, U_CUST_A1, U_NOBODY]) {
        await as(c, u);
        assertDenied(await attempt(c, `SELECT id FROM public.whatsapp_inbound`), `leer como ${u}`);
        assertDenied(
          await attempt(
            c,
            `INSERT INTO public.whatsapp_inbound (org_id, phone_number_id, wa_message_id, from_phone, msg_type, payload)
             VALUES ($1, $2, 'wamid.rls-x', '+584141234567', 'text', '{}')`,
            [ORG_A, PNID_A],
          ),
          `escribir como ${u}`,
        );
      }
    }));

  it("el personal ve los números de SU organización y no los de otra; el comprador y los ajenos no ven ninguno; nadie los cambia", () =>
    withTenants(async (c) => {
      await setup(c);
      for (const u of [U_OWNER_A, U_ADMIN_A, U_STAFF_A]) {
        await as(c, u);
        const r = await attempt(c, `SELECT phone_number_id FROM public.whatsapp_numbers`);
        assert.deepEqual(
          r.rows.map((x) => x.phone_number_id),
          [PNID_A],
          `visibles para ${u}`,
        );
      }
      for (const u of [U_CUST_A1, U_NOBODY]) {
        await as(c, u);
        assert.equal((await attempt(c, `SELECT 1 FROM public.whatsapp_numbers`)).rowCount, 0, `ve algo ${u}`);
      }
      await as(c, U_OWNER_A);
      assertDenied(
        await attempt(c, `INSERT INTO public.whatsapp_numbers (phone_number_id, org_id) VALUES ('910000000000009', $1)`, [ORG_A]),
        "insertar",
      );
      assertDenied(await attempt(c, `UPDATE public.whatsapp_numbers SET label = 'x'`), "actualizar");
      assertDenied(await attempt(c, `DELETE FROM public.whatsapp_numbers`), "borrar");
    }));

  it("un id de mensaje es único (idempotencia) y un número pertenece a una sola organización", () =>
    withTenants(async (c) => {
      await setup(c);
      const dup = await attempt(
        c,
        `INSERT INTO public.whatsapp_inbound (org_id, phone_number_id, wa_message_id, from_phone, msg_type, payload)
         VALUES ($1, $2, 'wamid.rls-1', '+584141234567', 'text', '{}')`,
        [ORG_A, PNID_A],
      );
      assert.equal(dup.error?.code, "23505");
      const dupNumber = await attempt(c, `INSERT INTO public.whatsapp_numbers (phone_number_id, org_id) VALUES ($1, $2)`, [
        PNID_A,
        ORG_B,
      ]);
      assert.equal(dupNumber.error?.code, "23505");
    }));
});

describe("consumidor final y ajustes del bot de WhatsApp (Fase 18.2)", () => {
  const PHONE = "+584141234567";
  const setup = async (c) => {
    await c.query(
      `INSERT INTO public.whatsapp_settings (org_id, allow_consumers, consumer_customer_id) VALUES ($1, true, $2), ($3, false, NULL)`,
      [ORG_A, C_A1, ORG_B],
    );
    await c.query(
      `INSERT INTO public.whatsapp_consumers (org_id, phone, display_name, customer_id) VALUES ($1, $2, 'Ana Pérez', $3)`,
      [ORG_A, PHONE, C_A1],
    );
  };

  it("anon no lee ni escribe nada de esto", () =>
    withTenants(async (c) => {
      await setup(c);
      await as(c, null);
      assertDenied(await attempt(c, `SELECT 1 FROM public.whatsapp_settings`), "settings");
      assertDenied(await attempt(c, `SELECT 1 FROM public.whatsapp_consumers`), "consumers");
    }));

  it("el personal ve los ajustes y los consumidores de SU organización y de ninguna otra", () =>
    withTenants(async (c) => {
      await setup(c);
      for (const u of [U_OWNER_A, U_ADMIN_A, U_STAFF_A]) {
        await as(c, u);
        const s = await attempt(c, `SELECT org_id FROM public.whatsapp_settings`);
        assert.deepEqual(ids(s), [ORG_A], `ajustes visibles para ${u}`);
        const k = await attempt(c, `SELECT org_id FROM public.whatsapp_consumers`);
        assert.equal(k.rowCount, 1, `consumidores visibles para ${u}`);
      }
      await as(c, U_OWNER_B);
      assert.deepEqual(ids(await attempt(c, `SELECT org_id FROM public.whatsapp_settings`)), [ORG_B]);
      assert.equal((await attempt(c, `SELECT 1 FROM public.whatsapp_consumers`)).rowCount, 0, "B no ve los de A");
    }));

  it("el comprador y quien no es de la organización no ven nada", () =>
    withTenants(async (c) => {
      await setup(c);
      for (const u of [U_CUST_A1, U_CUST_B, U_NOBODY]) {
        await as(c, u);
        assert.equal((await attempt(c, `SELECT 1 FROM public.whatsapp_settings`)).rowCount, 0, `ajustes ${u}`);
        assert.equal((await attempt(c, `SELECT 1 FROM public.whatsapp_consumers`)).rowCount, 0, `consumidores ${u}`);
      }
    }));

  it("solo el administrador cambia los ajustes de su propia organización", () =>
    withTenants(async (c) => {
      await setup(c);
      await as(c, U_STAFF_A);
      assertBlocked(
        await attempt(c, `UPDATE public.whatsapp_settings SET allow_consumers = false WHERE org_id = $1`, [ORG_A]),
        "staff cambia ajustes",
      );
      await as(c, U_ADMIN_A);
      const ok = await attempt(c, `UPDATE public.whatsapp_settings SET allow_consumers = false WHERE org_id = $1`, [ORG_A]);
      assert.equal(ok.rowCount, 1);
      assertBlocked(
        await attempt(c, `UPDATE public.whatsapp_settings SET allow_consumers = true WHERE org_id = $1`, [ORG_B]),
        "admin A cambia ajustes de B",
      );
    }));

  it("un administrador no puede apuntar al cliente genérico de otra organización", () =>
    withTenants(async (c) => {
      await setup(c);
      await as(c, U_ADMIN_A);
      const r = await attempt(c, `UPDATE public.whatsapp_settings SET consumer_customer_id = $1 WHERE org_id = $2`, [C_B1, ORG_A]);
      assert.ok(r.error, "debía fallar por la clave foránea compuesta");
      assert.equal(r.error.code, "23503");
    }));

  it("nadie escribe consumidores desde el navegador, ni siquiera el administrador", () =>
    withTenants(async (c) => {
      await setup(c);
      for (const u of [U_OWNER_A, U_ADMIN_A, U_STAFF_A, U_CUST_A1]) {
        await as(c, u);
        assertDenied(
          await attempt(
            c,
            `INSERT INTO public.whatsapp_consumers (org_id, phone, display_name, customer_id) VALUES ($1, '+584149999999', 'Intruso', $2)`,
            [ORG_A, C_A1],
          ),
          `insertar como ${u}`,
        );
        assertDenied(await attempt(c, `UPDATE public.whatsapp_consumers SET display_name = 'x'`), `actualizar como ${u}`);
        assertDenied(await attempt(c, `DELETE FROM public.whatsapp_consumers`), `borrar como ${u}`);
      }
    }));

  it("un teléfono es una sola persona por tienda, y el nombre debe tener entre 2 y 60 caracteres", () =>
    withTenants(async (c) => {
      await setup(c);
      const dup = await attempt(
        c,
        `INSERT INTO public.whatsapp_consumers (org_id, phone, display_name, customer_id) VALUES ($1, $2, 'Otra', $3)`,
        [ORG_A, PHONE, C_A1],
      );
      assert.equal(dup.error?.code, "23505");
      for (const bad of ["A", "x".repeat(61)]) {
        const r = await attempt(
          c,
          `INSERT INTO public.whatsapp_consumers (org_id, phone, display_name, customer_id) VALUES ($1, '+584148888888', $2, $3)`,
          [ORG_A, bad, C_A1],
        );
        assert.equal(r.error?.code, "23514", `nombre ${bad.length} caracteres`);
      }
    }));
});

describe("conversaciones del bot de WhatsApp (Fase 18.3)", () => {
  const PHONE = "+584141234567";
  const PNID = "920000000000001";
  const setup = async (c) => {
    await c.query(`INSERT INTO public.whatsapp_numbers (phone_number_id, org_id) VALUES ($1, $2)`, [PNID, ORG_A]);
    await c.query(
      `INSERT INTO public.whatsapp_conversations (org_id, phone, state, mode) VALUES ($1, $2, 'menu', 'bot'), ($3, $2, 'menu', 'bot')`,
      [ORG_A, PHONE, ORG_B],
    );
    await c.query(
      `INSERT INTO public.whatsapp_outbound (org_id, phone, seq, kind, body) VALUES ($1, $2, 0, 'text', '{"kind":"text","text":"hola"}'), ($3, $2, 0, 'text', '{"kind":"text","text":"hola"}')`,
      [ORG_A, PHONE, ORG_B],
    );
  };

  it("anon no lee ni escribe nada de esto", () =>
    withTenants(async (c) => {
      await setup(c);
      await as(c, null);
      assertDenied(await attempt(c, `SELECT 1 FROM public.whatsapp_conversations`), "conversations");
      assertDenied(await attempt(c, `SELECT 1 FROM public.whatsapp_outbound`), "outbound");
    }));

  it("el personal ve las conversaciones y respuestas de SU organización y de ninguna otra", () =>
    withTenants(async (c) => {
      await setup(c);
      for (const u of [U_OWNER_A, U_ADMIN_A, U_STAFF_A]) {
        await as(c, u);
        const conv = await attempt(c, `SELECT org_id FROM public.whatsapp_conversations`);
        assert.deepEqual(ids(conv), [ORG_A], `conversaciones visibles para ${u}`);
        const out = await attempt(c, `SELECT org_id FROM public.whatsapp_outbound`);
        assert.deepEqual(ids(out), [ORG_A], `respuestas visibles para ${u}`);
      }
    }));

  it("el comprador y quien no es de la organización no ven nada", () =>
    withTenants(async (c) => {
      await setup(c);
      for (const u of [U_CUST_A1, U_CUST_B, U_NOBODY]) {
        await as(c, u);
        assert.equal((await attempt(c, `SELECT 1 FROM public.whatsapp_conversations`)).rowCount, 0, `conversaciones ${u}`);
        assert.equal((await attempt(c, `SELECT 1 FROM public.whatsapp_outbound`)).rowCount, 0, `respuestas ${u}`);
      }
    }));

  it("nadie escribe conversaciones ni respuestas desde el navegador, ni el administrador (el bot es de la API)", () =>
    withTenants(async (c) => {
      await setup(c);
      for (const u of [U_OWNER_A, U_ADMIN_A, U_STAFF_A, U_CUST_A1]) {
        await as(c, u);
        assertDenied(await attempt(c, `UPDATE public.whatsapp_conversations SET mode = 'bot'`), `actualizar conversación ${u}`);
        assertDenied(await attempt(c, `DELETE FROM public.whatsapp_conversations`), `borrar conversación ${u}`);
        assertDenied(
          await attempt(c, `INSERT INTO public.whatsapp_outbound (org_id, phone, kind, body) VALUES ($1, $2, 'text', '{}')`, [ORG_A, PHONE]),
          `insertar respuesta ${u}`,
        );
      }
    }));

  it("cada mensaje se contesta una sola vez: (inbound_id, seq) es único", () =>
    withTenants(async (c) => {
      await setup(c);
      await c.query(
        `INSERT INTO public.whatsapp_inbound (id, org_id, phone_number_id, wa_message_id, from_phone, msg_type, payload)
         VALUES ('00000000-0000-0000-0000-0000000000aa', $1, $2, 'wamid.rls-conv', $3, 'text', '{}')`,
        [ORG_A, PNID, PHONE],
      );
      const q = `INSERT INTO public.whatsapp_outbound (org_id, phone, inbound_id, seq, kind, body)
                 VALUES ($1, $2, '00000000-0000-0000-0000-0000000000aa', 0, 'text', '{}')`;
      assert.equal((await attempt(c, q, [ORG_A, PHONE])).rowCount, 1);
      assert.equal((await attempt(c, q, [ORG_A, PHONE])).error?.code, "23505");
    }));

  it("el pedido por WhatsApp no se puede repetir: (org_id, source_ref) es único", () =>
    withTenants(async (c) => {
      const q = `INSERT INTO public.web_orders (org_id, customer_id, total_usd, exchange_rate_used, items, source_ref)
                 VALUES ($1, $2, 10, 40, $3, 'wa:wamid.rls-dup')`;
      assert.equal((await attempt(c, q, [ORG_A, C_A1, ITEMS])).rowCount, 1);
      assert.equal((await attempt(c, q, [ORG_A, C_A1, ITEMS])).error?.code, "23505");
      // Otra organización puede usar la misma referencia: la unicidad es por tienda.
      assert.equal(
        (await attempt(c, q.replace("$2", "$2"), [ORG_B, C_B1, ITEMS])).rowCount,
        1,
      );
    }));
});

describe("pedidos públicos: ajustes y canal (Fase 22.1)", () => {
  const setup = async (c) => {
    await c.query(
      `INSERT INTO public.public_order_settings (org_id, enabled, customer_id, help_phone) VALUES ($1, true, $2, '+582869999999'), ($3, false, NULL, NULL)`,
      [ORG_A, C_A1, ORG_B],
    );
  };

  it("anon no lee ni escribe los ajustes", () =>
    withTenants(async (c) => {
      await setup(c);
      await as(c, null);
      assertDenied(await attempt(c, `SELECT 1 FROM public.public_order_settings`), "leer");
      assertDenied(await attempt(c, `UPDATE public.public_order_settings SET enabled = false`), "actualizar");
    }));

  it("el personal ve los ajustes de SU organización y de ninguna otra; el comprador y los ajenos, nada", () =>
    withTenants(async (c) => {
      await setup(c);
      for (const u of [U_OWNER_A, U_ADMIN_A, U_STAFF_A]) {
        await as(c, u);
        assert.deepEqual(ids(await attempt(c, `SELECT org_id FROM public.public_order_settings`)), [ORG_A], u);
      }
      for (const u of [U_CUST_A1, U_CUST_B, U_NOBODY]) {
        await as(c, u);
        assert.equal((await attempt(c, `SELECT 1 FROM public.public_order_settings`)).rowCount, 0, u);
      }
    }));

  it("solo el administrador cambia los ajustes, y solo los de su organización", () =>
    withTenants(async (c) => {
      await setup(c);
      await as(c, U_STAFF_A);
      assertBlocked(
        await attempt(c, `UPDATE public.public_order_settings SET enabled = false WHERE org_id = $1`, [ORG_A]),
        "staff cambia los ajustes",
      );
      await as(c, U_ADMIN_A);
      const ok = await attempt(c, `UPDATE public.public_order_settings SET help_phone = '+584121234567' WHERE org_id = $1`, [ORG_A]);
      assert.equal(ok.rowCount, 1);
      assertBlocked(
        await attempt(c, `UPDATE public.public_order_settings SET enabled = true WHERE org_id = $1`, [ORG_B]),
        "admin A cambia los de B",
      );
    }));

  it("no se activa sin cliente genérico, y el cliente debe ser de la misma organización", () =>
    withTenants(async (c) => {
      await setup(c);
      await as(c, U_ADMIN_A);
      const noCustomer = await attempt(c, `UPDATE public.public_order_settings SET customer_id = NULL WHERE org_id = $1`, [ORG_A]);
      assert.equal(noCustomer.error?.code, "23514");
      const foreign = await attempt(c, `UPDATE public.public_order_settings SET customer_id = $1 WHERE org_id = $2`, [C_B1, ORG_A]);
      assert.equal(foreign.error?.code, "23503");
    }));

  it("el teléfono de ayuda debe estar en formato internacional", () =>
    withTenants(async (c) => {
      await setup(c);
      await as(c, U_ADMIN_A);
      for (const bad of ["0412-1234567", "584121234567", "+0412"]) {
        const r = await attempt(c, `UPDATE public.public_order_settings SET help_phone = $1 WHERE org_id = $2`, [bad, ORG_A]);
        assert.equal(r.error?.code, "23514", bad);
      }
    }));

  it("el canal web_public y la cédula de contacto tienen forma válida; un canal inventado no entra", () =>
    withTenants(async (c) => {
      const insert = (channel, doc) =>
        attempt(
          c,
          `INSERT INTO public.web_orders (org_id, customer_id, total_usd, exchange_rate_used, items, channel, contact_document)
           VALUES ($1, $2, 1, 1, '[{"sku":"A","quantity":1,"unit_price_usd":1}]'::jsonb, $3, $4)`,
          [ORG_A, C_A1, channel, doc],
        );
      assert.equal((await insert("web_public", "V12345678")).rowCount, 1);
      assert.equal((await insert("web_public", null)).rowCount, 1);
      assert.equal((await insert("telegram", null)).error?.code, "23514");
      for (const bad of ["12345678", "V-12345678", "X12345678", "V1234", "v12345678"]) {
        assert.equal((await insert("web_public", bad)).error?.code, "23514", bad);
      }
    }));
});

describe("pedidos del vendedor: canal y autor (Fase 22.4)", () => {
  const insert = (c, channel, createdBy) =>
    attempt(
      c,
      `INSERT INTO public.web_orders (org_id, customer_id, total_usd, exchange_rate_used, items, channel, created_by)
       VALUES ($1, $2, 1, 1, '[{"sku":"A","quantity":1,"unit_price_usd":1}]'::jsonb, $3, $4)`,
      [ORG_A, C_A1, channel, createdBy],
    );

  it("el canal staff admite autor; ningún otro canal lo admite; un canal inventado no entra", () =>
    withTenants(async (c) => {
      assert.equal((await insert(c, "staff", U_STAFF_A)).rowCount, 1);
      assert.equal((await insert(c, "staff", null)).rowCount, 1);
      assert.equal((await insert(c, "web", U_STAFF_A)).error?.code, "23514");
      assert.equal((await insert(c, "web_public", U_STAFF_A)).error?.code, "23514");
      assert.equal((await insert(c, "mostrador", null)).error?.code, "23514");
    }));

  it("el autor debe ser un usuario real, y si se borra el usuario el pedido se conserva", () =>
    withTenants(async (c) => {
      assert.equal(
        (await insert(c, "staff", "99999999-9999-4999-8999-999999999999")).error?.code,
        "23503",
      );
      assert.equal((await insert(c, "staff", U_STAFF_A)).rowCount, 1);
      await c.query(`DELETE FROM public.org_members WHERE user_id = $1`, [U_STAFF_A]);
      await c.query(`DELETE FROM auth.users WHERE id = $1`, [U_STAFF_A]);
      const left = await c.query(
        `SELECT created_by FROM public.web_orders WHERE org_id = $1 AND channel = 'staff'`,
        [ORG_A],
      );
      assert.equal(left.rowCount, 1);
      assert.equal(left.rows[0].created_by, null);
    }));
});
