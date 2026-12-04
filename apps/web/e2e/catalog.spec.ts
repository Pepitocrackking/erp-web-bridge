import { expect, test } from "@playwright/test";
import {
  PASSWORD,
  USERS,
  login,
  loginAndOpenCatalog,
  signOut,
  openCategories,
  searchProducts,
} from "./helpers";

// Datos del seed (demo-saint, tasa 36,50): P00001 cuesta $ 4,70 en la lista base y $ 4,23 en la
// lista Mayorista del cliente C00001 (-10 %). 4,23 x 36,5 = 154,395 -> Bs. 154,40.

test.describe("acceso", () => {
  test("sin sesión, /catalogo manda al login", async ({ page }) => {
    await page.goto("/catalogo");
    await expect(page).toHaveURL(/\/login$/);
  });

  test("una contraseña incorrecta no entra y muestra el error", async ({ page }) => {
    await login(page, USERS.customer, "mala-clave");
    // Next añade su propio role="alert" (anunciador de rutas): se acota al mensaje del formulario.
    await expect(page.locator("form").getByRole("alert")).toHaveText(
      "Correo o contraseña incorrectos.",
    );
    await expect(page).toHaveURL(/\/login$/);
  });

  test("credenciales incorrectas: alerta clara, correo conservado, campos marcados y foco en la contraseña", async ({
    page,
  }) => {
    await login(page, USERS.customer, "mala-clave");
    const alert = page.locator("form").getByRole("alert");
    await expect(alert).toHaveText("Correo o contraseña incorrectos.");
    await expect(page).toHaveURL(/\/login$/);

    const email = page.getByLabel("Correo");
    const password = page.getByLabel("Contraseña");
    await expect(email).toHaveValue(USERS.customer); // el correo se conserva
    await expect(password).toHaveValue(""); // la contraseña nunca
    await expect(password).toBeFocused();
    await expect(email).toHaveAttribute("aria-invalid", "true");
    await expect(password).toHaveAttribute("aria-invalid", "true");
    await expect(password).toHaveAccessibleDescription("Correo o contraseña incorrectos.");

    // Corregir y volver a intentar entra.
    await password.fill(PASSWORD);
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await expect(page).toHaveURL(/\/catalogo$/);
  });

  test("un correo que no existe da el mismo mensaje que una contraseña mala (no revela cuentas)", async ({
    page,
  }) => {
    await login(page, "fantasma-que-no-existe@demo-saint.test", "cualquier-clave-123");
    await expect(page.locator("form").getByRole("alert")).toHaveText(
      "Correo o contraseña incorrectos.",
    );
    await expect(page.getByLabel("Correo")).toHaveValue("fantasma-que-no-existe@demo-saint.test");
    await expect(page.getByLabel("Contraseña")).toBeFocused();
  });

  test("salir cierra la sesión", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await signOut(page);
    await expect(page).toHaveURL(/\/login$/);
    await page.goto("/catalogo");
    await expect(page).toHaveURL(/\/login$/);
  });
});

test.describe("catálogo", () => {
  test("el comprador ve su precio de lista en USD y en Bs con la tasa vigente", async ({
    page,
  }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await expect(page.getByTestId("rate")).toHaveText("Tasa del día: Bs. 36,50 por USD");

    await searchProducts(page, "P00001");
    const card = page.getByRole("article", { name: "Producto demo 1" });
    await expect(card.getByTestId("price-usd")).toHaveText("$ 4,23");
    await expect(card.getByTestId("price-bs")).toHaveText("Bs. 154,40");
    await expect(page.getByTestId("result-count")).toHaveText("1 producto");
  });

  test("el personal ve el precio base", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.admin);
    await searchProducts(page, "P00001");
    const card = page.getByRole("article", { name: "Producto demo 1" });
    await expect(card.getByTestId("price-usd")).toHaveText("$ 4,70");
    await expect(card.getByTestId("price-bs")).toHaveText("Bs. 171,55");
  });

  test("busca por nombre y sin resultados lo dice", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await searchProducts(page, "demo 2");
    // Producto demo 2, 20 (inactivo, oculto), 21..29: solo los activos.
    await expect(page.getByRole("article", { name: "Producto demo 2", exact: true })).toBeVisible();
    await expect(page.getByRole("article", { name: "Producto demo 20" })).toHaveCount(0);

    await searchProducts(page, "zzz-no-existe");
    await expect(page.getByText("No hay productos que coincidan con la búsqueda.")).toBeVisible();
  });

  test("caracteres especiales en la búsqueda no rompen la página", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await page.getByRole("searchbox", { name: "Buscar productos" }).fill('a,b)(%_"\\');
    await page.getByRole("button", { name: "Buscar" }).click();
    await expect(page.getByTestId("result-count")).toBeVisible();
  });

  test("filtra por categoría desde la hamburguesa y el contador coincide con el total", async ({
    page,
  }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    // Las categorías no están sueltas en la pantalla: viven dentro del panel de la hamburguesa.
    await expect(page.getByRole("link", { name: /^Bebidas/ })).toHaveCount(0);
    const drawer = await openCategories(page);
    const link = drawer.getByRole("link", { name: /^Bebidas\s*\d+$/ });
    const count = Number((await link.textContent())!.match(/(\d+)$/)![1]);
    await link.click();
    await expect(page).toHaveURL(/category=Bebidas/);
    await expect(drawer).toBeHidden(); // elegir cierra el panel
    await expect(page.getByTestId("result-count")).toHaveText(
      count === 1 ? "1 producto" : `${count} productos`,
    );
    // El filtro activo se ve como una etiqueta que se puede quitar, y el panel lo marca.
    const chip = page.getByTestId("filter-chip");
    await expect(chip).toContainText("Bebidas");
    const reopened = await openCategories(page);
    await expect(reopened.getByRole("link", { name: /^Bebidas/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await page.keyboard.press("Escape");
    await chip.getByRole("link", { name: "Quitar la categoría Bebidas" }).click();
    await expect(page).not.toHaveURL(/category=/);
    await expect(page.getByTestId("filter-chip")).toHaveCount(0);
  });

  test("la búsqueda filtra mientras se escribe, sin Enter ni botón, y borrar devuelve todo", async ({
    page,
  }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await page.waitForLoadState("networkidle"); // hidratación terminada antes de escribir
    const total = Number(
      (await page.getByTestId("result-count").textContent())!.match(/^(\d+) productos$/)![1],
    );
    const box = page.getByRole("searchbox", { name: "Buscar productos" });
    await box.pressSequentially("P00001", { delay: 40 });
    // Nadie pulsó Enter ni «Buscar»: la dirección y los resultados siguen al texto.
    await expect(page).toHaveURL(/q=P00001/);
    await expect(page.getByRole("article")).toHaveCount(1);
    await expect(page.getByRole("article", { name: "Producto demo 1" })).toBeVisible();
    await expect(box).toBeFocused(); // el foco no se pierde al recargar los resultados
    await expect(box).toHaveValue("P00001");

    await page.getByRole("button", { name: "Borrar la búsqueda" }).click();
    await expect(page).not.toHaveURL(/q=/);
    await expect(box).toHaveValue("");
    await expect(page.getByTestId("result-count")).toHaveText(`${total} productos`);
  });

  test("la búsqueda conserva la categoría elegida", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await page.waitForLoadState("networkidle");
    const drawer = await openCategories(page);
    await drawer.getByRole("link", { name: /^Bebidas/ }).click();
    await expect(page).toHaveURL(/category=Bebidas/);
    await page.getByRole("searchbox", { name: "Buscar productos" }).pressSequentially("demo 1");
    await expect(page).toHaveURL(/q=demo\+1/);
    await expect(page).toHaveURL(/category=Bebidas/);
  });

  test("la hamburguesa está arriba a la izquierda y se opera con el teclado", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await page.waitForLoadState("networkidle");
    const button = page.getByRole("button", { name: "Categorías" });
    const box = (await button.boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(box.x, "esquina izquierda").toBeLessThan(viewport.width * 0.25);
    expect(box.y, "parte de arriba").toBeLessThan(60);
    // Es lo primero de la cabecera: antes que el buscador y que el carrito.
    const search = (await page.getByRole("searchbox", { name: "Buscar productos" }).boundingBox())!;
    expect(box.x).toBeLessThan(search.x);

    await button.focus();
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name: "Categorías" });
    await expect(drawer).toBeVisible();
    // Mientras el panel está abierto el resto de la página es inerte: Tab recorre el panel (o sale al navegador) y
    // nunca cae en el buscador, el carrito ni las tarjetas de detrás.
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press("Tab");
      const inside = await drawer.evaluate(
        (el) => el.contains(document.activeElement) || document.activeElement === document.body,
      );
      expect(inside, `Tab ${i + 1} cayó fuera del panel`).toBe(true);
    }
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(button).toBeFocused(); // el foco vuelve a la hamburguesa
  });

  test("el carrito es un icono con el número y sin la palabra a la vista", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await page.waitForLoadState("networkidle");
    const cart = page.getByRole("link", { name: /^Carrito/ });
    await expect(cart).toHaveAttribute("href", "/carrito");
    await expect(cart.locator("svg")).toBeVisible();
    await expect(cart).not.toContainText("Carrito"); // se sobreentiende: solo el icono y el contador
    await expect(cart).toHaveAccessibleName(/^Carrito, (vacío|\d+ productos?)$/);
  });

  test("el comprador no ve productos inactivos y el personal tampoco en el catálogo", async ({
    page,
  }) => {
    await loginAndOpenCatalog(page, USERS.staff);
    await searchProducts(page, "P00010");
    await expect(page.getByText("No hay productos que coincidan con la búsqueda.")).toBeVisible();
  });

  test("aislamiento entre empresas: cada usuario ve solo su catálogo", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.otherOrgAdmin);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Comercial Beta");
    await expect(page.getByRole("article", { name: /^Artículo beta/ }).first()).toBeVisible();
    await expect(page.getByRole("article", { name: /^Producto demo/ })).toHaveCount(0);
  });

  test("la paginación reparte los productos activos en páginas de 24", async ({ page }) => {
    // demo-saint tiene al menos 27 productos visibles (otras pruebas pueden agregar más).
    await loginAndOpenCatalog(page, USERS.customer);
    const total = Number(
      (await page.getByTestId("result-count").textContent())!.match(/^(\d+) productos$/)![1],
    );
    expect(total).toBeGreaterThan(24);
    const pages = Math.ceil(total / 24);
    await expect(page.getByRole("article")).toHaveCount(24);
    await expect(page.getByText(`Página 1 de ${pages}`)).toBeVisible();
    await page.getByRole("link", { name: "Siguiente →" }).click();
    await expect(page).toHaveURL(/page=2/);
    await expect(page.getByRole("article")).toHaveCount(Math.min(24, total - 24));
    await expect(page.getByText(`Página 2 de ${pages}`)).toBeVisible();
  });

  test("una empresa con pocos productos no muestra paginación", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.otherOrgAdmin);
    await expect(page.getByRole("navigation", { name: "Paginación" })).toHaveCount(0);
  });
});
