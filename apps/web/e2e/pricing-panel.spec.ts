import { expect, test } from "@playwright/test";
import { DEMO_ORG_ID, USERS, loginAndOpenCatalog, psql } from "./helpers";

// Panel de precios (Fase 10, tarea 10.4): listas, asignación a clientes, precio por lista y tramos.
// Crea su propia lista (código aleatorio) y la borra al terminar, con el cliente C00005 como sujeto.

const CUSTOMER = "C00005"; // Pedro Pérez (contado): en el seed no tiene lista
const SKU = "P00003"; // activo; precio base 12,10

test.describe("panel de precios y listas", () => {
  test("el administrador crea una lista, se la asigna a un cliente y define precio y tramos", async ({
    page,
  }) => {
    const code = `E2E${Date.now().toString(36).toUpperCase()}`;
    const customerRow = () => page.getByTestId("customer-row").filter({ hasText: CUSTOMER });
    const product = () => page.getByTestId("product-pricing").filter({ hasText: SKU });
    try {
      await loginAndOpenCatalog(page, USERS.admin);
      await page.goto("/admin");
      await page.getByRole("link", { name: "Precios y listas" }).click();
      await expect(page.getByRole("heading", { name: "Precios y listas" })).toBeVisible();

      // Crear la lista (y rechazar un código repetido).
      const create = page.getByRole("form", { name: "Nueva lista" });
      await create.getByLabel("Código").fill(code);
      await create.getByLabel("Nombre").fill("Lista de prueba E2E");
      await create.getByRole("button", { name: "Crear lista" }).click();
      await expect(page.getByRole("status")).toContainText(`Lista ${code} creada`);
      const listItem = page.getByTestId("price-list").filter({ hasText: code });
      await expect(listItem).toContainText("0 cliente(s)");

      await create.getByLabel("Código").fill(code);
      await create.getByLabel("Nombre").fill("Repetida");
      await create.getByRole("button", { name: "Crear lista" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "Ya existe" })).toBeVisible();

      // Asignarla al cliente.
      await page.getByRole("textbox", { name: "Buscar cliente" }).fill(CUSTOMER);
      await page.getByRole("button", { name: "Buscar" }).first().click();
      await expect(customerRow()).toBeVisible();
      await customerRow()
        .getByLabel(`Lista de ${CUSTOMER}`)
        .selectOption({ label: `${code} · Lista de prueba E2E` });
      await customerRow().getByRole("button", { name: "Asignar" }).click();
      await expect(page.getByRole("status")).toContainText("Lista asignada");
      await expect(page.getByTestId("price-list").filter({ hasText: code })).toContainText(
        "1 cliente(s)",
      );
      expect(
        psql(
          `select count(*) from b2b_customers where erp_customer_code='${CUSTOMER}' and org_id='${DEMO_ORG_ID}' and price_list_id=(select id from price_lists where org_id='${DEMO_ORG_ID}' and code='${code}')`,
        ),
      ).toBe("1");

      // No se puede borrar una lista con clientes.
      await page
        .getByTestId("price-list")
        .filter({ hasText: code })
        .getByRole("button", { name: "Eliminar" })
        .click();
      await expect(page.getByRole("alert").filter({ hasText: "clientes asignados" })).toBeVisible();

      // Precio por lista y tramos.
      await page
        .getByTestId("price-list")
        .filter({ hasText: code })
        .getByRole("link", { name: "Precios y tramos" })
        .click();
      await expect(page).toHaveURL(/list=/);
      await expect(page.getByText("Elige una lista para ver")).toHaveCount(0);
      await page.getByLabel("Producto (nombre o código)").fill(SKU);
      await page.getByRole("button", { name: "Ver" }).click();
      await expect(product()).toContainText("Precio base: $ 12,10");

      await product().getByLabel("Precio en la lista (USD)").fill("10,50");
      await product().getByRole("button", { name: "Guardar precio" }).click();
      await expect(page.getByRole("status")).toContainText("Precio de lista guardado");
      expect(
        psql(
          `select price_usd from product_prices where org_id='${DEMO_ORG_ID}' and price_list_id=(select id from price_lists where org_id='${DEMO_ORG_ID}' and code='${code}')`,
        ),
      ).toBe("10.50");

      // Tramo mayor que el precio de lista: se rechaza. Uno válido: se guarda y se ve.
      await product().getByLabel("Desde (unidades)").fill("10");
      await product().getByLabel("Precio unitario (USD)").last().fill("11");
      await product().getByRole("button", { name: "Agregar tramo" }).click();
      await expect(
        page.getByRole("alert").filter({ hasText: "mayor que el precio de la lista" }),
      ).toBeVisible();

      await product().getByLabel("Desde (unidades)").fill("10");
      await product().getByLabel("Precio unitario (USD)").last().fill("9,50");
      await product().getByRole("button", { name: "Agregar tramo" }).click();
      await expect(page.getByRole("status")).toContainText("Tramo agregado");
      await expect(product().getByTestId("tier")).toContainText("Desde 10 unidades");
      await expect(product().getByTestId("tier")).toContainText("$ 9,50");

      // Un tramo con más unidades y precio mayor: rechazado (el precio no puede subir).
      await product().getByLabel("Desde (unidades)").fill("20");
      await product().getByLabel("Precio unitario (USD)").last().fill("10");
      await product().getByRole("button", { name: "Agregar tramo" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "no puede subir" })).toBeVisible();

      // Quitar el tramo y el precio propio.
      await product().getByRole("button", { name: "Quitar" }).click();
      await expect(page.getByRole("status")).toContainText("Tramo eliminado");
      await expect(product().getByTestId("tier")).toHaveCount(0);
      await product().getByLabel("Precio en la lista (USD)").fill("");
      await product().getByRole("button", { name: "Guardar precio" }).click();
      await expect(page.getByRole("status")).toContainText("Precio de lista quitado");

      // Desasignar y borrar la lista.
      await page.goto(`/admin/precios?cq=${CUSTOMER}`);
      await customerRow()
        .getByLabel(`Lista de ${CUSTOMER}`)
        .selectOption({ label: "Sin lista (precio base)" });
      await customerRow().getByRole("button", { name: "Asignar" }).click();
      await expect(page.getByRole("status")).toContainText("Lista asignada");
      await page
        .getByTestId("price-list")
        .filter({ hasText: code })
        .getByRole("button", { name: "Eliminar" })
        .click();
      await expect(page.getByRole("status")).toContainText("Lista eliminada");
      await expect(page.getByTestId("price-list").filter({ hasText: code })).toHaveCount(0);
    } finally {
      psql(
        `update b2b_customers set price_list_id=null where org_id='${DEMO_ORG_ID}' and erp_customer_code='${CUSTOMER}' and price_list_id in (select id from price_lists where org_id='${DEMO_ORG_ID}' and code='${code}')`,
      );
      psql(`delete from price_lists where org_id='${DEMO_ORG_ID}' and code='${code}'`);
    }
  });

  test("el personal sin rol de administración y los compradores no entran", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.customer);
    await page.goto("/admin/precios");
    await expect(page).toHaveURL(/\/catalogo$/);
  });

  test("el staff tampoco administra precios", async ({ page }) => {
    await loginAndOpenCatalog(page, USERS.staff);
    await page.goto("/admin/precios");
    await expect(page).toHaveURL(/\/catalogo$/);
  });
});
