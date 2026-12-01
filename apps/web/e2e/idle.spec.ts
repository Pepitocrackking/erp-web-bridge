import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { USERS, loginAndOpenCatalog, login } from "./helpers";

// 17.6: cierre de sesión por inactividad (5 min). El lado del cliente se prueba con el reloj
// simulado de Playwright (arranca en la hora real, para que lo que escribe en la cookie sea
// coherente con el reloj del servidor); el lado del servidor, con una cookie de actividad vencida.

const MIN = 60_000;
const COOKIE = "erpwb_activity";
const ORIGIN = "http://localhost:3100";

async function activityCookie(context: BrowserContext) {
  return (await context.cookies(ORIGIN)).find((c) => c.name === COOKIE);
}

async function setActivity(context: BrowserContext, ts: number) {
  await context.addCookies([{ name: COOKIE, value: String(ts), url: ORIGIN }]);
}

/**
 * Deja la página «quieta» antes de fabricar una cookie de actividad vencida.
 *
 * Una pantalla con sesión sigue viva después de cargar: Next precarga los enlaces que ve (/carrito, /pedidos,
 * /admin, cada categoría…) y esas peticiones de fondo pasan por el proxy como cualquier otra. Si una de ellas
 * llega DESPUÉS de fabricar la cookie vieja, el servidor hace lo correcto (cierra la sesión y borra sus cookies) y
 * la navegación del test, que sale detrás, llega ya sin sesión y aterriza en /login sin `?motivo=inactividad`.
 * Era la intermitencia de ~1 de cada 12 corridas. En el producto no se pierde nada (una pestaña viva cierra por
 * su propio temporizador, con aviso), así que la carrera es del test: sin página no hay peticiones de fondo.
 */
async function quiet(page: Page) {
  await page.goto("about:blank");
}

test.describe("cierre de sesión por inactividad", () => {
  test("sin actividad: aviso a los 4:30 con cuenta regresiva y cierre a los 5:00", async ({
    page,
  }) => {
    await page.clock.install({ time: new Date() });
    await loginAndOpenCatalog(page, USERS.customer);
    const warning = page.getByTestId("idle-warning");
    await expect(warning).toBeHidden();

    await page.clock.fastForward("04:20");
    await expect(warning).toBeHidden();

    await page.clock.fastForward("00:15"); // 4:35
    await expect(warning).toBeVisible();
    await expect(warning).toHaveAccessibleName("¿Sigues ahí?");
    await expect(page.getByTestId("idle-countdown")).toHaveText(/^0:(2\d|1\d)$/);
    await expect(page.getByRole("button", { name: "Seguir conectado" })).toBeFocused();

    await page.clock.fastForward("00:30"); // pasados los 5:00
    await expect(page).toHaveURL(/\/login\?motivo=inactividad$/);
    await expect(page.getByTestId("idle-notice")).toHaveText(/Tu sesión se cerró por inactividad/);

    // La sesión terminó de verdad: sin volver a entrar no se llega al catálogo.
    await page.goto("/catalogo");
    await expect(page).toHaveURL(/\/login$/);
  });

  test("«Seguir conectado» mantiene la sesión y reinicia la cuenta", async ({ page }) => {
    await page.clock.install({ time: new Date() });
    await loginAndOpenCatalog(page, USERS.customer);

    await page.clock.fastForward("04:40");
    await expect(page.getByTestId("idle-warning")).toBeVisible();
    await page.getByRole("button", { name: "Seguir conectado" }).click();
    await expect(page.getByTestId("idle-warning")).toBeHidden();

    await page.clock.fastForward("04:00"); // 4 min desde el clic: aún no hay aviso
    await expect(page.getByTestId("idle-warning")).toBeHidden();
    await expect(page).toHaveURL(/\/catalogo$/);

    await page.clock.fastForward("01:10"); // pasan 5 min desde el clic
    await expect(page).toHaveURL(/\/login\?motivo=inactividad$/);
  });

  test("la actividad real del usuario evita el aviso", async ({ page }) => {
    await page.clock.install({ time: new Date() });
    await loginAndOpenCatalog(page, USERS.customer);

    for (let i = 0; i < 3; i++) {
      await page.clock.fastForward("04:00");
      await page.mouse.move(100 + i * 20, 200 + i * 10);
      await page.keyboard.press("Shift");
    }
    await expect(page.getByTestId("idle-warning")).toBeHidden();
    await expect(page).toHaveURL(/\/catalogo$/);
  });

  test("la actividad de otra pestaña mantiene viva la sesión de ésta", async ({
    page,
    context,
  }) => {
    await page.clock.install({ time: new Date() });
    await loginAndOpenCatalog(page, USERS.customer);

    // Segunda pestaña, con su propio reloj, en la misma sesión.
    const other = await context.newPage();
    await other.clock.install({ time: new Date() });
    await other.goto("/catalogo");
    await expect(other).toHaveURL(/\/catalogo$/);

    // Esta pestaña envejece 4:20 sin que su usuario haga nada...
    await page.clock.fastForward("04:20");
    // ...pero en la otra el usuario trabaja: su actividad llega por localStorage.
    await other.bringToFront();
    await other.mouse.move(300, 300);
    await other.keyboard.press("Shift");

    await page.bringToFront();
    await page.clock.fastForward("00:40"); // sin la otra pestaña ya habría vencido (5:00)
    await expect(page.getByTestId("idle-warning")).toBeHidden();
    await expect(page).toHaveURL(/\/catalogo$/);
    await other.close();
  });

  test("también se aplica al personal en el panel", async ({ page }) => {
    await page.clock.install({ time: new Date() });
    await loginAndOpenCatalog(page, USERS.admin);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Panel de administración" })).toBeVisible();
    await page.clock.fastForward("05:05");
    await expect(page).toHaveURL(/\/login\?motivo=inactividad$/);
  });
});

test.describe("cookie de actividad (servidor)", () => {
  test("al entrar se fija la cookie de actividad", async ({ page, context }) => {
    const before = Date.now();
    await loginAndOpenCatalog(page, USERS.customer);
    const cookie = await activityCookie(context);
    expect(cookie).toBeDefined();
    expect(Number(cookie!.value)).toBeGreaterThanOrEqual(before - 5_000);
    expect(cookie!.httpOnly).toBe(false); // el navegador la renueva mientras haya actividad
    expect(cookie!.sameSite).toBe("Lax");
  });

  test("una cookie de hace más de 5 minutos termina la sesión en el servidor", async ({
    page,
    context,
  }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await quiet(page);
    await setActivity(context, Date.now() - 6 * MIN);

    await page.goto("/catalogo");
    await expect(page).toHaveURL(/\/login\?motivo=inactividad$/);
    await expect(page.getByTestId("idle-notice")).toBeVisible();
    expect(await activityCookie(context)).toBeUndefined();

    // La sesión de Supabase también se cerró: otra ruta protegida pide entrar de nuevo.
    await page.goto("/carrito");
    await expect(page).toHaveURL(/\/login$/);
  });

  test("una cookie de hace 4 minutos todavía vale", async ({ page, context }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await quiet(page);
    await setActivity(context, Date.now() - 4 * MIN);
    await page.goto("/catalogo");
    await expect(page).toHaveURL(/\/catalogo$/);
  });

  test("también protege /admin y /carrito, no solo el catálogo", async ({ page, context }) => {
    await login(page, USERS.admin);
    await expect(page).toHaveURL(/\/catalogo$/);
    for (const path of ["/admin", "/carrito"]) {
      await quiet(page);
      await setActivity(context, Date.now() - 10 * MIN);
      await page.goto(path);
      await expect(page).toHaveURL(/\/login\?motivo=inactividad$/);
      await login(page, USERS.admin);
      await expect(page).toHaveURL(/\/catalogo$/);
    }
  });

  test("sin cookie (sesión anterior a esta función) empieza a contar desde ahora", async ({
    page,
    context,
  }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await context.clearCookies({ name: COOKIE });
    await page.goto("/catalogo");
    await expect(page).toHaveURL(/\/catalogo$/);
    expect(await activityCookie(context)).toBeDefined();
  });

  test("entrar de nuevo con una cookie vieja de otra sesión NO cierra la sesión nueva", async ({
    page,
    context,
  }) => {
    await setActivity(context, Date.now() - 3 * 24 * 60 * MIN); // sobrante de hace tres días
    await login(page, USERS.customer);
    await expect(page).toHaveURL(/\/catalogo$/);
    await page.reload();
    await expect(page).toHaveURL(/\/catalogo$/);
  });

  test("salir borra la cookie y las páginas públicas ignoran una vieja", async ({
    page,
    context,
  }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await page.getByRole("button", { name: "Salir" }).click();
    await expect(page).toHaveURL(/\/login$/);
    expect(await activityCookie(context)).toBeUndefined();

    await setActivity(context, Date.now() - 60 * MIN);
    await page.goto("/login");
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByTestId("idle-notice")).toHaveCount(0);
  });
});
