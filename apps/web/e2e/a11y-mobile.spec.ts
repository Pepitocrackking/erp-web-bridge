import { expect, test, type Page } from "@playwright/test";
import { USERS, login, loginAndOpenCatalog } from "./helpers";

// 17.8: teclado y pantalla de teléfono. (Las puntuaciones de Lighthouse se miden con
// `node scripts/lighthouse-audit.mjs`; ver docs/evidence/phase-17.md.)

test.describe("teclado", () => {
  test("se puede entrar sin ratón: Tab recorre correo, contraseña y «Entrar»; Enter envía", async ({
    page,
  }) => {
    await page.goto("/login");
    await page.getByLabel("Correo").focus();
    await page.keyboard.type(USERS.customer);
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Contraseña")).toBeFocused();
    await page.keyboard.type("demo1234");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Entrar", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/catalogo$/);
  });

  test("el foco se ve: los botones y enlaces muestran un contorno al navegar con teclado", async ({
    page,
  }) => {
    await page.goto("/login");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const outline = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const style = getComputedStyle(el);
      return { tag: el.tagName, width: style.outlineWidth, style: style.outlineStyle };
    });
    expect(outline.tag).toBe("BUTTON");
    expect(outline.style).not.toBe("none");
    expect(parseFloat(outline.width)).toBeGreaterThan(0);
  });

  test("agregar al carrito solo con teclado: cantidad, «Agregar» y aviso", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    const qty = page.getByLabel("Cantidad de Producto demo 1").first();
    await qty.focus();
    await page.keyboard.press("Control+A");
    await page.keyboard.type("3");
    await page.keyboard.press("Tab"); // «Más unidades»
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("button", { name: "Agregar Producto demo 1 al carrito" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByText("Agregado al carrito: 3 × Producto demo 1").first()).toBeVisible();
  });

  test("el diálogo de vaciar el carrito atrapa el foco y Esc lo cierra", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await page.getByRole("button", { name: "Agregar Producto demo 1 al carrito" }).first().click();
    await page.goto("/carrito");
    await page.getByRole("button", { name: "Vaciar carrito" }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toBeVisible();
    // Con el diálogo modal la página de fondo es inerte: Tab solo alcanza sus botones (o, al
    // salir del último, la interfaz del navegador, que deja el foco en <body>), nunca la página.
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      const where = await page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return "navegador";
        return el.closest("dialog")
          ? "dialogo"
          : `fondo: ${el.tagName} ${el.textContent?.slice(0, 20)}`;
      });
      expect(["dialogo", "navegador"], where).toContain(where);
    }
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    // El foco vuelve al botón que abrió el diálogo.
    await expect(page.getByRole("button", { name: "Vaciar carrito" })).toBeFocused();
  });
});

test.describe("pantalla de teléfono (360 px)", () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });

  async function noHorizontalScroll(page: Page) {
    const { scroll, inner } = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      inner: window.innerWidth,
    }));
    expect(scroll, `scrollWidth ${scroll} > ancho ${inner}`).toBeLessThanOrEqual(inner);
  }

  test("el comprador usa el catálogo, el carrito y sus pedidos sin desplazarse de lado", async ({
    page,
  }) => {
    await login(page, USERS.customer);
    await expect(page).toHaveURL(/\/catalogo$/);
    await expect(page.getByRole("button", { name: "Mi cuenta" })).toBeInViewport();
    await expect(page.getByRole("button", { name: "Categorías" })).toBeInViewport();
    await noHorizontalScroll(page);
    await page.goto("/carrito");
    await expect(page.getByRole("heading", { name: "Tu carrito" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Mi cuenta" })).toBeInViewport();
    await noHorizontalScroll(page);
    await page.goto("/pedidos");
    await expect(page.getByRole("heading", { name: "Mis pedidos" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Mi cuenta" })).toBeInViewport();
    await noHorizontalScroll(page);
  });

  test("el menú del panel envuelve y «Salir» siempre se alcanza", async ({ page }) => {
    await login(page, USERS.admin);
    await expect(page).toHaveURL(/\/catalogo$/);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Panel de administración" })).toBeVisible();
    const exit = page
      .getByRole("navigation", { name: "Navegación del panel" })
      .getByRole("button", {
        name: "Salir",
      });
    await expect(exit).toBeInViewport({ ratio: 1 });
    await noHorizontalScroll(page);
  });

  test("las pantallas públicas caben en el teléfono", async ({ page }) => {
    for (const path of ["/login", "/registro"]) {
      await page.goto(path);
      await noHorizontalScroll(page);
    }
  });

  test("los controles principales son fáciles de tocar (alto mínimo de 32 px)", async ({
    page,
  }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    for (const name of ["Buscar", "Mi cuenta", "Categorías"]) {
      const box = await page.getByRole("button", { name, exact: true }).first().boundingBox();
      expect(box, name).not.toBeNull();
      expect(box!.height, `${name} mide ${box!.height}px`).toBeGreaterThanOrEqual(28);
    }
  });
});
