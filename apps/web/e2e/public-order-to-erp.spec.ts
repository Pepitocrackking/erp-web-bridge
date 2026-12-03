import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { API_URL, psql } from "./helpers";

/**
 * Fase 22.5: del navegador de una persona SIN cuenta al borrador del ERP, con todo real. La persona arma su pedido en
 * `/pedir/<slug>`, el BINARIO del agente (login SQL restringido `erp_agent`) lo deja como borrador en el sandbox de Saint
 * (SQL Server en Docker) y las tablas fiscales y maestras del sandbox no cambian. Cubre una cédula nueva (va al cliente
 * genérico), la cédula de un cliente de Saint (va a ese cliente sin revelar nada de él), el reintento con la misma
 * clave (no duplica) y el abuso (límites por cédula, cuerpos enormes, documentos inválidos).
 *
 * Necesita `pnpm db:start`, el contenedor `saint-sql` (`bash scripts/saint-sandbox.sh up`) y Go. Crea y borra su propia
 * tienda (e2e-pedir-erp) y un «consumidor final» (CF0001) en el sandbox.
 */
const SLUG = "e2e-pedir-erp";
const AGENT_KEY = randomBytes(16).toString("hex");
const GENERIC_CODE = "CF0001";
const SAINT_CODE = "C00002"; // BODEGA LA ESQUINA C.A., J-31043818-2 en el sandbox
const SAINT_NAME = "BODEGA LA ESQUINA";
const SAINT_DOC = "J310438182";
const REPO = path.resolve(__dirname, "../../..");
const MAPPING = path.join(REPO, "infra/saint-sandbox/mapping.saint.yaml").replaceAll("\\", "/");
const AGENT_DSN =
  "sqlserver://erp_agent:Agent_Demo_2026%21@localhost:14330?database=SAINT_DEMO&encrypt=disable";
const ORG = `(select id from public.organizations where slug = '${SLUG}')`;

/** SQL Server del sandbox como administrador: para preparar, comprobar y limpiar (el agente NUNCA usa `sa`). */
function sandbox(sql: string): string {
  return execFileSync(
    "docker",
    [
      "exec",
      "saint-sql",
      "bash",
      "-c",
      `/opt/mssql-tools18/bin/sqlcmd -C -S localhost -U sa -P "$MSSQL_SA_PASSWORD" -d SAINT_DEMO -h -1 -W -b -Q "SET NOCOUNT ON; ${sql}"`,
    ],
    { encoding: "utf8" },
  )
    .replaceAll("\r", "")
    .trim();
}

/** Huella (filas y suma de control) de las tablas fiscales y maestras: no deben cambiar por un pedido público. */
const PROTECTED = ["SAFACT", "SAITEMFAC", "SAACXC", "SACLIE", "SAPROD", "SAEXIS"];
function fingerprint(): Record<string, string> {
  return Object.fromEntries(
    PROTECTED.map((t) => [
      t,
      sandbox(
        `SELECT CAST(COUNT(*) AS VARCHAR(20)) + '|' + CAST(ISNULL(CHECKSUM_AGG(CHECKSUM(*)), 0) AS VARCHAR(20)) FROM ${t}`,
      ),
    ]),
  );
}

test.describe.serial("Fase 22.5: del pedido público al borrador de Saint", () => {
  let dir: string;
  let exe: string;
  let config: string;
  let before: Record<string, string>;
  const webIds: string[] = [];

  function runAgent(): { code: number | null; log: string } {
    const r = spawnSync(exe, ["-config", config, "-once"], { encoding: "utf8", timeout: 120_000 });
    return { code: r.status, log: `${r.stdout}${r.stderr}` };
  }

  /** Producto con existencias, para pedirlo desde la página. */
  let product: { sku: string; name: string; price: number };

  function cleanup() {
    for (const id of webIds) {
      try {
        sandbox(
          `DELETE FROM SAITEMPED WHERE NumeroD IN (SELECT NumeroD FROM SAPEDIDO WHERE NumeroWeb = '${id}'); DELETE FROM SAPEDIDO WHERE NumeroWeb = '${id}'`,
        );
      } catch {
        /* el pedido no llegó a Saint */
      }
    }
    try {
      sandbox(`DELETE FROM SACLIE WHERE CodClie = '${GENERIC_CODE}'`);
    } catch {
      /* ya no estaba */
    }
    psql(`delete from public.organizations where slug = '${SLUG}'`);
  }

  test.beforeAll(() => {
    test.setTimeout(240_000);
    dir = mkdtempSync(path.join(tmpdir(), "pedir-erp-"));
    exe = path.join(dir, process.platform === "win32" ? "erp-agent.exe" : "erp-agent");
    config = path.join(dir, "agent.yaml");
    execFileSync("go", ["build", "-o", exe, "./cmd/erp-agent"], {
      cwd: path.join(REPO, "packages/erp-agent"),
      env: { ...process.env, CGO_ENABLED: "0" },
    });
    writeFileSync(
      config,
      [
        "api:",
        `  url: ${API_URL}`,
        `  api_key: ${AGENT_KEY}`,
        "erp:",
        "  type: saint",
        "  saint:",
        `    dsn: "${AGENT_DSN}"`,
        `    mapping_file: ${MAPPING}`,
        "store:",
        `  path: ${path.join(dir, "agent.db").replaceAll("\\", "/")}`,
        "log:",
        "  format: text",
        "",
      ].join("\n"),
    );
    cleanup();
    // El «consumidor final» del comercio: un cliente más del ERP, al que van los pedidos de quien no es cliente.
    sandbox(
      `INSERT INTO SACLIE (CodClie, Descrip, ID3, LimiteCred, Saldo, Activo) VALUES ('${GENERIC_CODE}', 'CONSUMIDOR FINAL', 'J-000000000', 0, 0, 1)`,
    );
    psql(
      `insert into public.organizations (name, slug, erp_type, api_key_hash, exchange_rate_bs)
       values ('Bodega E2E Saint', '${SLUG}', 'saint', encode(extensions.digest('${AGENT_KEY}','sha256'),'hex'), 40)`,
    );
  });

  test.afterAll(() => {
    try {
      cleanup();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("el agente real sincroniza el catálogo y los clientes, y la tienda activa los pedidos públicos", () => {
    test.setTimeout(240_000);
    const sync = runAgent();
    expect(sync.code, sync.log).toBe(0);
    const [sku, name, price] = psql(
      `select erp_sku || '|' || name || '|' || price_usd from public.products
        where org_id = ${ORG} and is_active and stock > 5 order by erp_sku limit 1`,
    ).split("|") as [string, string, string];
    product = { sku, name, price: Number(price) };
    expect(
      psql(
        `select count(*) from public.b2b_customers where org_id = ${ORG} and erp_customer_code in ('${GENERIC_CODE}', '${SAINT_CODE}')`,
      ),
    ).toBe("2");
    psql(`insert into public.public_order_settings (org_id, enabled, customer_id, help_phone)
          values (${ORG}, true, (select id from public.b2b_customers where org_id = ${ORG} and erp_customer_code = '${GENERIC_CODE}'), '+582869990000')`);
    // Foto de las tablas protegidas ANTES de cualquier pedido (ya con el consumidor final creado).
    before = fingerprint();
    expect(Object.values(before).every((v) => /^\d+\|-?\d+$/.test(v))).toBe(true);
  });

  async function orderFromPage(
    page: import("@playwright/test").Page,
    who: { document: string; first: string; last: string; phone: string },
  ) {
    await page.goto(`/pedir/${SLUG}?q=${encodeURIComponent(product.sku)}`);
    await page.waitForLoadState("networkidle"); // hidratación terminada antes de escribir la cantidad
    await page.getByLabel(`Cantidad de ${product.name}`).fill("2");
    await page.getByRole("button", { name: `Agregar ${product.name} al pedido` }).click();
    await page.getByTestId("cart-link").click();
    await expect(page.getByTestId("total-usd")).toContainText(
      (product.price * 2).toLocaleString("es-VE", { minimumFractionDigits: 2 }),
    );
    await page.getByLabel("Cédula o RIF").fill(who.document);
    await page.getByLabel("Nombre", { exact: true }).fill(who.first);
    await page.getByLabel("Apellido").fill(who.last);
    await page.getByLabel("Teléfono").fill(who.phone);
    await page.getByRole("button", { name: "Hacer pedido" }).click();
    await expect(page.getByTestId("placed")).toBeVisible();
    return (await page.getByTestId("placed-ref").textContent())!;
  }

  test("una persona con una cédula nueva pide en el navegador y el agente lo deja como borrador a nombre del consumidor final", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const ref = await orderFromPage(page, {
      document: "V-90.123.456",
      first: "María José",
      last: "Pérez",
      phone: "0412-1234567",
    });
    const webId = psql(
      `select id from public.web_orders where org_id = ${ORG} and contact_document = 'V90123456'`,
    );
    webIds.push(webId);
    expect(webId.slice(0, 8).toUpperCase()).toBe(ref);
    expect(sandbox(`SELECT COUNT(*) FROM SAPEDIDO WHERE NumeroWeb = '${webId}'`)).toBe("0");

    const run = runAgent();
    expect(run.code, run.log).toBe(0);
    expect(run.log).toContain("borrador creado");

    const reference = psql(
      `select erp_order_reference from public.web_orders where id = '${webId}'`,
    );
    expect(reference).toMatch(/^PW\d{7}$/);
    const header = sandbox(
      `SELECT NumeroD + '|' + Estado + '|' + CodClie + '|' + CAST(Monto AS VARCHAR(20)) + '|' + ISNULL(Notas, '') FROM SAPEDIDO WHERE NumeroWeb = '${webId}'`,
    );
    expect(header).toBe(
      `${reference}|B|${GENERIC_CODE}|${(product.price * 2).toFixed(2)}|Pedido web · María José Pérez · V90123456 · +584121234567 · Paga en la tienda`,
    );
    expect(
      sandbox(
        `SELECT CAST(SUM(Cantidad) AS VARCHAR(20)) + '|' + MIN(CodProd) FROM SAITEMPED WHERE NumeroD = '${reference}'`,
      ),
    ).toBe(`2.000|${product.sku}`);
    expect(psql(`select status from public.web_orders where id = '${webId}'`)).toBe(
      "synced_to_erp",
    );
  });

  test("con la cédula de un cliente de Saint el borrador es de ese cliente y la página no muestra nada de él", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    await orderFromPage(page, {
      document: SAINT_DOC.toLowerCase(),
      first: "Luis",
      last: "Gómez",
      phone: "+58 414 7654321",
    });
    const body = await page.locator("body").innerText();
    for (const secret of [SAINT_NAME, SAINT_CODE, "LIMITE", "crédito", "Saldo"]) {
      expect(body.toLowerCase()).not.toContain(secret.toLowerCase());
    }
    const webId = psql(
      `select id from public.web_orders where org_id = ${ORG} and contact_document = '${SAINT_DOC}'`,
    );
    webIds.push(webId);

    const run = runAgent();
    expect(run.code, run.log).toBe(0);
    const reference = psql(
      `select erp_order_reference from public.web_orders where id = '${webId}'`,
    );
    expect(reference).toMatch(/^PW\d{7}$/);
    expect(
      sandbox(`SELECT CodClie + '|' + Estado FROM SAPEDIDO WHERE NumeroWeb = '${webId}'`),
    ).toBe(`${SAINT_CODE}|B`);
    // El precio público (base) y sin tocar el crédito del cliente.
    expect(
      sandbox(`SELECT CAST(Monto AS VARCHAR(20)) FROM SAPEDIDO WHERE NumeroWeb = '${webId}'`),
    ).toBe((product.price * 2).toFixed(2));
  });

  test("reintentar con la misma clave no duplica: un pedido en la nube y un borrador en Saint", async ({
    request,
  }) => {
    test.setTimeout(240_000);
    const payload = {
      document: "V-91.000.001",
      firstName: "Ana",
      lastName: "Gil",
      phone: "0424-5550001",
      items: [{ sku: product.sku, quantity: 1 }],
      idempotencyKey: randomUUID(),
    };
    const first = await request.post(`${API_URL}/v1/public/orgs/${SLUG}/orders`, { data: payload });
    const again = await request.post(`${API_URL}/v1/public/orgs/${SLUG}/orders`, { data: payload });
    expect([first.status(), again.status()]).toEqual([201, 201]);
    const [a, b] = [await first.json(), await again.json()];
    expect(b.reference).toBe(a.reference);
    expect([a.duplicate, b.duplicate]).toEqual([false, true]);
    const webId = psql(
      `select id from public.web_orders where org_id = ${ORG} and contact_document = 'V91000001'`,
    );
    expect(webId).toMatch(/^[0-9a-f-]{36}$/); // una sola fila (si hubiera dos, psql devolvería dos líneas)
    webIds.push(webId);

    expect(runAgent().code).toBe(0);
    // Segundo ciclo del agente: no hay nada más que enviar y no se crea otro borrador.
    const second = runAgent();
    expect(second.code, second.log).toBe(0);
    expect(second.log).not.toContain("borrador creado");
    expect(sandbox(`SELECT COUNT(*) FROM SAPEDIDO WHERE NumeroWeb = '${webId}'`)).toBe("1");
  });

  test("el abuso se frena sin crear pedidos de más", async ({ request }) => {
    test.setTimeout(120_000);
    const create = (over: Record<string, unknown>) =>
      request.post(`${API_URL}/v1/public/orgs/${SLUG}/orders`, {
        data: {
          document: "V-92.000.002",
          firstName: "Pedro",
          lastName: "Ruiz",
          phone: "0416-5550002",
          items: [{ sku: product.sku, quantity: 1 }],
          idempotencyKey: randomUUID(),
          ...over,
        },
      });
    const countOrders = () =>
      Number(
        psql(
          `select count(*) from public.web_orders where org_id = ${ORG} and contact_document = 'V92000002'`,
        ),
      );

    // Misma cédula: los primeros 6 de la hora entran y del 7.º en adelante, 429 con Retry-After y el mismo mensaje.
    const statuses: number[] = [];
    let blocked: Awaited<ReturnType<typeof create>> | null = null;
    for (let i = 0; i < 8; i++) {
      const res = await create({ phone: `0416-55500${10 + i}` });
      statuses.push(res.status());
      if (res.status() === 429) blocked = res;
    }
    expect(statuses).toEqual([201, 201, 201, 201, 201, 201, 429, 429]);
    expect(Number(blocked!.headers()["retry-after"])).toBeGreaterThan(0);
    expect(countOrders()).toBe(6);
    // No se mandan al ERP: se borran de la nube antes del siguiente ciclo del agente.
    psql(`delete from public.web_orders where org_id = ${ORG} and contact_document = 'V92000002'`);

    // Documento o teléfono inválidos, campos de más y cuerpos enormes: nunca crean nada.
    for (const bad of [{ document: "abc" }, { phone: "123" }, { total_usd: 1 }, { items: [] }]) {
      expect(
        (
          await create({
            ...bad,
            document: (bad as { document?: string }).document ?? "V-93.000.003",
          })
        ).status(),
      ).toBe(400);
    }
    const huge = await request.post(`${API_URL}/v1/public/orgs/${SLUG}/orders`, {
      data: { note: "x".repeat(40_000) },
    });
    expect(huge.status()).toBe(413);
    expect(
      psql(
        `select count(*) from public.web_orders where org_id = ${ORG} and contact_document in ('V93000003')`,
      ),
    ).toBe("0");

    // Una cédula de cliente y una desconocida son indistinguibles para quien las prueba.
    const known = await create({
      document: SAINT_DOC,
      phone: "0414-5550003",
      idempotencyKey: randomUUID(),
    });
    const unknown = await create({
      document: "V-94.000.004",
      phone: "0414-5550004",
      idempotencyKey: randomUUID(),
    });
    expect(known.status()).toBe(unknown.status());
    expect(Object.keys(await known.json()).sort()).toEqual(
      Object.keys(await unknown.json()).sort(),
    );
    psql(
      `delete from public.web_orders where org_id = ${ORG} and contact_document in ('${SAINT_DOC}', 'V94000004') and status = 'pending_sync'`,
    );
  });

  test("las tablas fiscales y maestras del sandbox no cambiaron", () => {
    const after = fingerprint();
    expect(after).toEqual(before);
  });
});
