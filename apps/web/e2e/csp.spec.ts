import { expect, test, type Page } from "@playwright/test";
import { USERS, login } from "./helpers";

/**
 * Fase 20.3: CSP con nonce por petición (proxy.ts + lib/csp.ts), comprobada en el servidor real y con un navegador:
 * las pantallas principales funcionan SIN una sola infracción, y un script inyectado no corre.
 */

const nonceOf = (csp: string) => /'nonce-([^']+)'/.exec(csp)?.[1] ?? "";

/** Recoge las infracciones que el navegador detecta en la página. Hay que llamarlo antes de navegar. */
async function watchViolations(page: Page): Promise<string[]> {
  const found: string[] = [];
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      (window as unknown as { __csp: string[] }).__csp.push(
        `${e.violatedDirective} → ${e.blockedURI || "inline"} (${e.sourceFile}:${e.lineNumber})`,
      );
    });
  });
  page.on("console", (m) => {
    if (/content security policy/i.test(m.text())) found.push(`consola: ${m.text()}`);
  });
  return found;
}
const violations = async (page: Page, consola: string[]) => [
  ...consola,
  ...((await page.evaluate(
    () => (window as unknown as { __csp?: string[] }).__csp ?? [],
  )) as string[]),
];

test.describe("Content-Security-Policy con nonce", () => {
  test("cada petición trae un nonce distinto y los scripts de la página lo llevan", async ({
    request,
  }) => {
    const a = await request.get("/login");
    const b = await request.get("/login");
    const cspA = a.headers()["content-security-policy"]!;
    const cspB = b.headers()["content-security-policy"]!;
    expect(nonceOf(cspA)).not.toBe("");
    expect(nonceOf(cspA)).not.toBe(nonceOf(cspB));
    const script = /script-src ([^;]+)/.exec(cspA)![1]!;
    expect(script).toContain("'strict-dynamic'");
    expect(script).not.toContain("'unsafe-inline'");
    expect(cspA).toContain("frame-ancestors 'none'");
    expect(cspA).toContain("object-src 'none'");

    // Todo <script> inline de la página lleva el nonce de ESA respuesta.
    const html = await a.text();
    const tags = [...html.matchAll(/<script\b([^>]*)>/g)].map((m) => m[1]!);
    expect(tags.length).toBeGreaterThan(0);
    for (const attrs of tags) expect(attrs).toContain(`nonce="${nonceOf(cspA)}"`);
  });

  test("un manejador en línea inyectado (XSS) no se ejecuta y se informa de la infracción", async ({
    page,
  }) => {
    const consola = await watchViolations(page);
    await page.goto("/login");
    await expect(page.getByLabel("Correo")).toBeVisible();
    // Lo que haría un XSS: HTML inyectado con un manejador de evento en línea.
    const ran = await page.evaluate(async () => {
      const w = window as unknown as { __pwned?: boolean };
      document.body.insertAdjacentHTML(
        "beforeend",
        '<img src="/no-existe.png" onerror="window.__pwned = true">',
      );
      await new Promise((r) => setTimeout(r, 500));
      return w.__pwned === true;
    });
    expect(ran).toBe(false);
    expect((await violations(page, consola)).some((v) => v.includes("script-src"))).toBe(true);
  });

  test("el endpoint de informes acepta una infracción, descarta basura y limita el tamaño", async ({
    request,
  }) => {
    const ok = await request.post("/csp-report", {
      headers: { "content-type": "application/csp-report" },
      data: JSON.stringify({
        "csp-report": { "violated-directive": "script-src", "blocked-uri": "inline" },
      }),
    });
    expect(ok.status()).toBe(204);
    const junk = await request.post("/csp-report", { data: "no es json" });
    expect(junk.status()).toBe(204);
    const big = await request.post("/csp-report", {
      headers: { "content-type": "application/csp-report" },
      data: "x".repeat(20_000),
    });
    expect(big.status()).toBe(413);
  });

  test("las pantallas públicas funcionan sin infracciones", async ({ page }) => {
    const consola = await watchViolations(page);
    for (const path of ["/login", "/registro", "/offline"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      expect(await violations(page, consola), path).toEqual([]);
    }
  });

  test("comprador: catálogo (con Realtime), carrito y pedidos sin infracciones", async ({
    page,
  }) => {
    const consola = await watchViolations(page);
    await login(page, USERS.customer);
    await expect(page).not.toHaveURL(/\/login/);
    for (const path of ["/catalogo", "/carrito", "/pedidos"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1500); // da tiempo a Realtime (websocket) y al service worker
      expect(await violations(page, consola), path).toEqual([]);
    }
    await page.goto("/catalogo");
    await expect(page.getByTestId("price-usd").first()).toBeVisible();
  });

  test("administrador: panel, precios, notificaciones y conversaciones sin infracciones", async ({
    page,
  }) => {
    const consola = await watchViolations(page);
    await login(page, USERS.admin);
    await expect(page).not.toHaveURL(/\/login/);
    for (const path of [
      "/admin",
      "/admin/precios",
      "/admin/notificaciones",
      "/admin/conversaciones",
      "/admin/solicitudes",
    ]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1500);
      expect(await violations(page, consola), path).toEqual([]);
    }
  });
});
