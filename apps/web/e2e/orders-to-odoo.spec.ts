import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { ANON_KEY, API_URL, PASSWORD, SUPABASE_URL, login, psql } from "./helpers";

/**
 * Gate 12, de punta a punta y con todo real: el BINARIO del agente (usuario restringido erp_agent de
 * Odoo) sincroniza el catálogo del sandbox de Odoo Community, el comprador hace un pedido en la web y el
 * agente lo deja como PRESUPUESTO en borrador (sale.order en «draft»). Ningún documento queda
 * confirmado, no se crea ninguna factura ni entrega. Con un usuario administrador de Odoo el agente se
 * niega a escribir pedidos.
 *
 * Necesita: `pnpm db:start` (Supabase completo), `bash scripts/odoo-sandbox.sh up` (Odoo en
 * http://localhost:18069) y Go. Si Odoo no responde, la prueba se omite. Crea y borra su propia
 * organización (e2e-odoo).
 */

const ORG_SLUG = "e2e-odoo";
const AGENT_KEY = "erp_e2e_odoo_key";
const ADMIN = "admin-odoo@example.test";
const BUYER = "buyer-odoo@example.test";
const REPO = path.resolve(__dirname, "../../..");
const MAPPING = path.join(REPO, "infra/odoo-sandbox/mapping.odoo.yaml").replaceAll("\\", "/");
const ODOO_URL = process.env.ODOO_URL ?? "http://localhost:18069";
const ODOO_DB = "ODOO_DEMO";

/** JSON-RPC de Odoo como administrador (solo para comprobar y limpiar; el agente nunca usa esta cuenta para escribir). */
async function odoo<T>(model: string, method: string, args: unknown[], kwargs = {}): Promise<T> {
  const call = async (service: string, m: string, a: unknown[]) => {
    const res = await fetch(`${ODOO_URL}/jsonrpc`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "call",
        id: 1,
        params: { service, method: m, args: a },
      }),
    });
    const body = (await res.json()) as { result?: T; error?: { data?: { message?: string } } };
    if (body.error) throw new Error(body.error.data?.message ?? "error de Odoo");
    return body.result as T;
  };
  const uid = await call("common", "login", [ODOO_DB, "admin", "admin"]);
  return call("object", "execute_kw", [ODOO_DB, uid, "admin", model, method, args, kwargs]);
}

const ctx = { context: { active_test: false } };

function cleanup() {
  psql(`delete from public.organizations where slug = '${ORG_SLUG}'`);
  psql(`delete from auth.users where email in ('${ADMIN}', '${BUYER}')`);
}

async function deleteQuotes(webIds: string[]) {
  for (const w of webIds) {
    const ids = await odoo<number[]>("sale.order", "search", [[["client_order_ref", "=", w]]], ctx);
    if (ids.length) {
      await odoo("sale.order", "action_cancel", [ids]).catch(() => undefined);
      await odoo("sale.order", "unlink", [ids]).catch(() => undefined);
    }
  }
}

test.describe("Gate 12: del pedido web al presupuesto en borrador de Odoo", () => {
  let dir: string;
  let exe: string;
  let config: string;
  let adminConfig: string;
  const created: string[] = [];

  function runAgent(cfg = config): { code: number | null; log: string } {
    const r = spawnSync(exe, ["-config", cfg, "-once"], { encoding: "utf8", timeout: 180_000 });
    return { code: r.status, log: `${r.stdout}${r.stderr}` };
  }

  const agentYaml = (user: string, password: string, dbFile: string) =>
    [
      "api:",
      `  url: ${API_URL}`,
      `  api_key: ${AGENT_KEY}`,
      "erp:",
      "  type: odoo",
      "  odoo:",
      `    url: ${ODOO_URL}`,
      `    database: ${ODOO_DB}`,
      `    login: ${user}`,
      `    password: ${password}`,
      `    mapping_file: ${MAPPING}`,
      "store:",
      `  path: ${path.join(dir, dbFile).replaceAll("\\", "/")}`,
      "log:",
      "  format: text",
      "",
    ].join("\n");

  test.beforeAll(async () => {
    try {
      const res = await fetch(`${ODOO_URL}/web/login`);
      test.skip(!res.ok, "Odoo no responde: bash scripts/odoo-sandbox.sh up");
    } catch {
      test.skip(true, "Odoo no responde: bash scripts/odoo-sandbox.sh up");
    }
    dir = mkdtempSync(path.join(tmpdir(), "gate12-"));
    exe = path.join(dir, process.platform === "win32" ? "erp-agent.exe" : "erp-agent");
    config = path.join(dir, "agent.yaml");
    adminConfig = path.join(dir, "agent-admin.yaml");
    execFileSync("go", ["build", "-o", exe, "./cmd/erp-agent"], {
      cwd: path.join(REPO, "packages/erp-agent"),
      env: { ...process.env, CGO_ENABLED: "0" },
    });
    writeFileSync(config, agentYaml("erp_agent", "agent_demo_2026", "agent.db"));
    writeFileSync(adminConfig, agentYaml("admin", "admin", "agent-admin.db"));
    cleanup();
    psql(
      `insert into public.organizations (name, slug, erp_type, api_key_hash)
       values ('E2E Odoo', '${ORG_SLUG}', 'odoo', encode(extensions.digest('${AGENT_KEY}', 'sha256'), 'hex'))`,
    );
  });

  test.afterAll(async () => {
    try {
      cleanup();
      if (created.length) await deleteQuotes(created);
    } finally {
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("catálogo de Odoo → pedido web → presupuesto en borrador; reintentar no duplica; con un administrador no se escribe", async ({
    page,
    request,
  }) => {
    test.setTimeout(300_000);
    const invoices = await odoo<number>("account.move", "search_count", [
      [["move_type", "=", "out_invoice"]],
    ]);
    const pickings = await odoo<number>("stock.picking", "search_count", [[]]);

    // 1) El agente real sincroniza el catálogo y los clientes de Odoo.
    const sync = runAgent();
    expect(sync.code, sync.log).toBe(0);
    expect(sync.log).toContain("login del ERP verificado");
    const org = psql(`select id from public.organizations where slug = '${ORG_SLUG}'`);
    expect(psql(`select count(*) from public.products where org_id = '${org}'`)).toBe("311");
    expect(psql(`select count(*) from public.products where org_id = '${org}' and is_active`)).toBe(
      "297",
    );
    expect(psql(`select count(*) from public.b2b_customers where org_id = '${org}'`)).toBe("48");
    expect(
      psql(
        `select price_usd || '|' || stock || '|' || category from public.products where org_id = '${org}' and erp_sku = 'P00001'`,
      ),
    ).toBe("2.09|264.00|BEBIDAS");

    // 2) Usuarios: un administrador y un comprador atado a un cliente con crédito holgado.
    const signup = async (email: string) => {
      const res = await request.post(`${SUPABASE_URL}/auth/v1/signup`, {
        headers: { apikey: ANON_KEY },
        data: { email, password: PASSWORD },
      });
      expect(res.status()).toBe(200);
      const body = await res.json();
      return (body.user?.id ?? body.id) as string;
    };
    const adminId = await signup(ADMIN);
    const buyerId = await signup(BUYER);
    const [customerId, customerCode] = psql(
      `select id || '|' || erp_customer_code from public.b2b_customers
        where org_id = '${org}' and is_active order by credit_limit_usd - current_debt_usd desc limit 1`,
    ).split("|") as [string, string];
    const sku = psql(
      `select erp_sku from public.products where org_id = '${org}' and is_active and stock > 5 order by erp_sku limit 1`,
    );
    psql(
      `insert into public.org_members (org_id, user_id, role) values ('${org}', '${adminId}', 'admin')`,
    );
    psql(
      `insert into public.org_members (org_id, user_id, role, customer_id) values ('${org}', '${buyerId}', 'customer', '${customerId}')`,
    );

    // 3) El administrador abre el panel en vivo.
    await login(page, ADMIN);
    await expect(page).toHaveURL(/\/catalogo$/);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Panel de administración" })).toBeVisible();
    await expect(page.getByTestId("live-status")).toHaveText("En vivo");

    // 4) El comprador hace su pedido por la API real.
    const auth = await request.post(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
      headers: { apikey: ANON_KEY },
      data: { email: BUYER, password: PASSWORD },
    });
    const token = (await auth.json()).access_token as string;
    const placed = await request.post(`${API_URL}/v1/orgs/${org}/orders`, {
      headers: { authorization: `Bearer ${token}` },
      data: { items: [{ sku, quantity: 2 }], notes: "Pedido del Gate 12" },
    });
    expect(placed.status()).toBe(201);
    const order = await placed.json();
    const id = order.id as string;
    created.push(id);
    const row = page.locator(`tr[data-order-id="${id}"]`);
    await expect(row.getByTestId("order-status")).toHaveText("Pendiente de enviar al ERP", {
      timeout: 15_000,
    });
    expect(
      await odoo<number>("sale.order", "search_count", [[["client_order_ref", "=", id]]], ctx),
    ).toBe(0);

    // 5) El agente real lo recoge y crea el presupuesto; el panel cambia sin recargar.
    const first = runAgent();
    expect(first.code, first.log).toBe(0);
    expect(first.log).toContain("presupuesto creado");
    await expect(row.getByTestId("order-status")).toHaveText("Enviado al ERP", { timeout: 20_000 });
    const reference = (await row.getByTestId("order-ref").textContent()) ?? "";
    expect(reference).toMatch(/^S\d{5}$/);

    // 6) En Odoo: un presupuesto en borrador con el cliente, el total y los renglones; sin facturas ni entregas.
    const [quote] = await odoo<
      {
        name: string;
        state: string;
        amount_total: number;
        invoice_status: string;
        partner_id: [number, string];
        order_line: number[];
      }[]
    >("sale.order", "search_read", [[["client_order_ref", "=", id]]], {
      fields: ["name", "state", "amount_total", "invoice_status", "partner_id", "order_line"],
    });
    expect(quote.name).toBe(reference);
    expect(quote.state).toBe("draft");
    expect(quote.invoice_status).toBe("no");
    expect(quote.amount_total).toBeCloseTo(Number(order.total_usd), 2);
    const [partner] = await odoo<{ ref: string }[]>(
      "res.partner",
      "read",
      [[quote.partner_id[0]]],
      { fields: ["ref"] },
    );
    expect(partner.ref).toBe(customerCode);
    const lines = await odoo<{ product_id: [number, string]; product_uom_qty: number }[]>(
      "sale.order.line",
      "read",
      [quote.order_line],
      { fields: ["product_id", "product_uom_qty"] },
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]!.product_uom_qty).toBe(2);
    expect(lines[0]!.product_id[1]).toContain(`[${sku}]`);
    expect(
      psql(`select status || '|' || erp_order_reference from public.web_orders where id = '${id}'`),
    ).toBe(`synced_to_erp|${reference}`);
    expect(
      await odoo<number>(
        "sale.order",
        "search_count",
        [
          [
            ["state", "!=", "draft"],
            ["client_order_ref", "=", id],
          ],
        ],
        ctx,
      ),
    ).toBe(0);
    expect(
      await odoo<number>("account.move", "search_count", [[["move_type", "=", "out_invoice"]]]),
    ).toBe(invoices);
    expect(await odoo<number>("stock.picking", "search_count", [[]])).toBe(pickings);

    // 7) Reintento: la nube «pierde» la confirmación; el agente reutiliza el MISMO presupuesto.
    psql(
      `update public.web_orders set status = 'pending_sync', erp_order_reference = null, synced_at = null where id = '${id}'`,
    );
    await expect(row.getByTestId("order-status")).toHaveText("Pendiente de enviar al ERP", {
      timeout: 15_000,
    });
    const second = runAgent();
    expect(second.code, second.log).toBe(0);
    expect(second.log).toContain("el presupuesto ya existía");
    expect(second.log).not.toContain("presupuesto creado");
    await expect(row.getByTestId("order-status")).toHaveText("Enviado al ERP", { timeout: 20_000 });
    await expect(row.getByTestId("order-ref")).toHaveText(reference);
    expect(
      await odoo<number>("sale.order", "search_count", [[["client_order_ref", "=", id]]], ctx),
    ).toBe(1);

    // 8) Con el usuario administrador de Odoo el agente NO escribe pedidos (segunda capa del cero riesgo contable).
    const placed2 = await request.post(`${API_URL}/v1/orgs/${org}/orders`, {
      headers: { authorization: `Bearer ${token}` },
      data: { items: [{ sku, quantity: 1 }] },
    });
    expect(placed2.status()).toBe(201);
    const id2 = (await placed2.json()).id as string;
    created.push(id2);
    const unsafe = runAgent(adminConfig);
    expect(unsafe.log).toContain("pedidos detenidos");
    expect(unsafe.log).not.toContain("presupuesto creado");
    expect(
      await odoo<number>("sale.order", "search_count", [[["client_order_ref", "=", id2]]], ctx),
    ).toBe(0);
    expect(psql(`select status from public.web_orders where id = '${id2}'`)).toBe("pending_sync");
  });
});
