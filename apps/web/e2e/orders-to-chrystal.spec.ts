import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { ANON_KEY, API_URL, PASSWORD, SUPABASE_URL, login, psql } from "./helpers";

/**
 * Gate 13, de punta a punta contra el sandbox SUPUESTO de Chrystal (PostgreSQL en Docker; el adaptador NO está
 * validado contra un Chrystal real): el BINARIO del agente (rol restringido erp_agent) sincroniza el catálogo, el
 * comprador hace un pedido en la web y el agente lo deja como BORRADOR en `pedidos_web`. Las tablas fiscales
 * quedan idénticas. Con el rol propietario de la base el agente se niega a escribir pedidos.
 *
 * Necesita: `pnpm db:start` (Supabase completo), `bash scripts/chrystal-sandbox.sh up` (contenedor chrystal-db) y Go.
 * Si el sandbox no está, la prueba se omite. Crea y borra su propia organización (e2e-chrystal).
 */

const ORG_SLUG = "e2e-chrystal";
const AGENT_KEY = "erp_e2e_chrystal_key";
const ADMIN = "admin-chrystal@example.test";
const BUYER = "buyer-chrystal@example.test";
const REPO = path.resolve(__dirname, "../../..");
const MAPPING = path
  .join(REPO, "infra/chrystal-sandbox/mapping.chrystal.yaml")
  .replaceAll("\\", "/");
const AGENT_DSN = "postgres://erp_agent:agent_demo_2026@localhost:15432/chrystal_demo";
const OWNER_DSN = "postgres://chrystal:chrystal_demo_2026@localhost:15432/chrystal_demo";

/** Consulta al PostgreSQL del sandbox como propietario (solo para comprobar y limpiar; el agente nunca usa esta cuenta). */
function chrystal(sql: string): string {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      "chrystal-db",
      "psql",
      "-U",
      "chrystal",
      "-d",
      "chrystal_demo",
      "-v",
      "ON_ERROR_STOP=1",
      "-t",
      "-A",
      "-q",
      "-c",
      sql,
    ],
    { encoding: "utf8" },
  )
    .replaceAll("\r", "")
    .trim();
}

function sandboxUp(): boolean {
  try {
    return chrystal("select count(*) from articulos") === "311";
  } catch {
    return false;
  }
}

/** Huella de las tablas fiscales y maestras: si cambia, alguien escribió donde no debía. */
function fingerprint(): string {
  return ["facturas", "factura_items", "cuentas_por_cobrar", "articulos", "clientes", "categorias"]
    .map(
      (t) =>
        `${t}=${chrystal(`select count(*)::text || ':' || coalesce(md5(string_agg(x::text, '|' order by x::text)), '') from ${t} x`)}`,
    )
    .join("\n");
}

function cleanup() {
  psql(`delete from public.organizations where slug = '${ORG_SLUG}'`);
  psql(`delete from auth.users where email in ('${ADMIN}', '${BUYER}')`);
}

test.describe("Gate 13: del pedido web al borrador de Chrystal (sandbox supuesto)", () => {
  let dir: string;
  let exe: string;
  let config: string;
  let ownerConfig: string;
  const created: string[] = [];

  function runAgent(cfg = config): { code: number | null; log: string } {
    const r = spawnSync(exe, ["-config", cfg, "-once"], { encoding: "utf8", timeout: 180_000 });
    return { code: r.status, log: `${r.stdout}${r.stderr}` };
  }

  const agentYaml = (dsn: string, dbFile: string) =>
    [
      "api:",
      `  url: ${API_URL}`,
      `  api_key: ${AGENT_KEY}`,
      "erp:",
      "  type: chrystal",
      "  chrystal:",
      `    dsn: "${dsn}"`,
      `    mapping_file: ${MAPPING}`,
      "store:",
      `  path: ${path.join(dir, dbFile).replaceAll("\\", "/")}`,
      "log:",
      "  format: text",
      "",
    ].join("\n");

  test.beforeAll(() => {
    test.skip(
      !sandboxUp(),
      "el sandbox de Chrystal no responde: bash scripts/chrystal-sandbox.sh up",
    );
    dir = mkdtempSync(path.join(tmpdir(), "gate13-"));
    exe = path.join(dir, process.platform === "win32" ? "erp-agent.exe" : "erp-agent");
    config = path.join(dir, "agent.yaml");
    ownerConfig = path.join(dir, "agent-owner.yaml");
    execFileSync("go", ["build", "-o", exe, "./cmd/erp-agent"], {
      cwd: path.join(REPO, "packages/erp-agent"),
      env: { ...process.env, CGO_ENABLED: "0" },
    });
    writeFileSync(config, agentYaml(AGENT_DSN, "agent.db"));
    writeFileSync(ownerConfig, agentYaml(OWNER_DSN, "agent-owner.db"));
    cleanup();
    psql(
      `insert into public.organizations (name, slug, erp_type, api_key_hash)
       values ('E2E Chrystal', '${ORG_SLUG}', 'chrystal', encode(extensions.digest('${AGENT_KEY}', 'sha256'), 'hex'))`,
    );
  });

  test.afterAll(() => {
    try {
      cleanup();
      for (const id of created) {
        chrystal(
          `delete from pedidos_web_items where numero in (select numero from pedidos_web where id_web = '${id}')`,
        );
        chrystal(`delete from pedidos_web where id_web = '${id}'`);
      }
    } finally {
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  test("catálogo → pedido web → borrador en Chrystal; reintentar no duplica; lo fiscal no cambia; con el propietario no se escribe", async ({
    page,
    request,
  }) => {
    test.setTimeout(300_000);
    const before = fingerprint();

    // 1) El agente real sincroniza el catálogo y los clientes del sandbox.
    const sync = runAgent();
    expect(sync.code, sync.log).toBe(0);
    expect(sync.log).toContain("login del ERP verificado");
    expect(sync.log).toContain("NO está validado contra un Chrystal real");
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
      data: { items: [{ sku, quantity: 2 }], notes: "Pedido del Gate 13" },
    });
    expect(placed.status()).toBe(201);
    const order = await placed.json();
    const id = order.id as string;
    created.push(id);
    const row = page.locator(`tr[data-order-id="${id}"]`);
    await expect(row.getByTestId("order-status")).toHaveText("Pendiente de enviar al ERP", {
      timeout: 15_000,
    });
    expect(chrystal(`select count(*) from pedidos_web where id_web = '${id}'`)).toBe("0");

    // 5) El agente real lo recoge y lo deja como borrador; el panel cambia sin recargar.
    const first = runAgent();
    expect(first.code, first.log).toBe(0);
    expect(first.log).toContain("borrador creado");
    await expect(row.getByTestId("order-status")).toHaveText("Enviado al ERP", { timeout: 20_000 });
    const reference = (await row.getByTestId("order-ref").textContent()) ?? "";
    expect(reference).toMatch(/^PC\d{7}$/);

    // 6) En la base: un borrador con el id web, el cliente, el total y el renglón del pedido; sin tocar lo fiscal.
    expect(
      chrystal(
        `select numero || '|' || estado || '|' || cliente || '|' || total::text from pedidos_web where id_web = '${id}'`,
      ),
    ).toBe(`${reference}|BORRADOR|${customerCode}|${Number(order.total_usd).toFixed(2)}`);
    expect(
      chrystal(
        `select sum(cantidad)::text || '|' || min(articulo) from pedidos_web_items where numero = '${reference}'`,
      ),
    ).toBe(`2.000|${sku}`);
    expect(
      psql(`select status || '|' || erp_order_reference from public.web_orders where id = '${id}'`),
    ).toBe(`synced_to_erp|${reference}`);
    expect(fingerprint()).toBe(before);

    // 7) Reintento: la nube «pierde» la confirmación; el agente reutiliza el MISMO borrador.
    psql(
      `update public.web_orders set status = 'pending_sync', erp_order_reference = null, synced_at = null where id = '${id}'`,
    );
    await expect(row.getByTestId("order-status")).toHaveText("Pendiente de enviar al ERP", {
      timeout: 15_000,
    });
    const second = runAgent();
    expect(second.code, second.log).toBe(0);
    expect(second.log).toContain("el borrador ya existía");
    expect(second.log).not.toContain("borrador creado");
    await expect(row.getByTestId("order-status")).toHaveText("Enviado al ERP", { timeout: 20_000 });
    await expect(row.getByTestId("order-ref")).toHaveText(reference);
    expect(chrystal(`select count(*) from pedidos_web where id_web = '${id}'`)).toBe("1");
    expect(chrystal(`select count(*) from pedidos_web_items where numero = '${reference}'`)).toBe(
      "1",
    );

    // 8) Con el rol PROPIETARIO el agente NO escribe pedidos (segunda capa del cero riesgo contable).
    const placed2 = await request.post(`${API_URL}/v1/orgs/${org}/orders`, {
      headers: { authorization: `Bearer ${token}` },
      data: { items: [{ sku, quantity: 1 }] },
    });
    expect(placed2.status()).toBe(201);
    const id2 = (await placed2.json()).id as string;
    created.push(id2);
    const unsafe = runAgent(ownerConfig);
    expect(unsafe.log).toContain("pedidos detenidos");
    expect(unsafe.log).not.toContain("borrador creado");
    expect(chrystal(`select count(*) from pedidos_web where id_web = '${id2}'`)).toBe("0");
    expect(psql(`select status from public.web_orders where id = '${id2}'`)).toBe("pending_sync");
    expect(fingerprint()).toBe(before);
  });
});
