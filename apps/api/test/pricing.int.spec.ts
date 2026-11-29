import type { Pool } from "pg";
import { PricingService } from "../src/pricing/pricing.service";
import { cleanup, createTenant, newPool, type TestTenant } from "./helpers";

describe("motor de precios en la API (Postgres real)", () => {
  const service = new PricingService();
  let pool: Pool;
  let a: TestTenant;
  let b: TestTenant;
  let listA: string; // lista «Mayorista» de A
  let otherListA: string; // otra lista de A, con tramos distintos
  let listB: string;
  const orgs: string[] = [];

  const insertList = async (orgId: string, code: string): Promise<string> =>
    (
      await pool.query<{ id: string }>(
        "INSERT INTO public.price_lists (org_id, code, name) VALUES ($1, $2, $2) RETURNING id",
        [orgId, code],
      )
    ).rows[0]!.id;

  const insertProduct = async (orgId: string, sku: string, price: number, active = true) =>
    pool.query(
      `INSERT INTO public.products (org_id, erp_sku, name, price_usd, stock, sync_hash, is_active)
       VALUES ($1, $2, $2, $3, 100, 'h', $4)`,
      [orgId, sku, price, active],
    );

  const listPrice = (orgId: string, listId: string, sku: string, price: number) =>
    pool.query(
      `INSERT INTO public.product_prices (org_id, product_id, price_list_id, price_usd)
       SELECT $1, id, $2, $4 FROM public.products WHERE org_id = $1 AND erp_sku = $3`,
      [orgId, listId, sku, price],
    );

  const tier = (orgId: string, listId: string, sku: string, min: number, price: number) =>
    pool.query(
      `INSERT INTO public.product_price_tiers (org_id, product_id, price_list_id, min_quantity, price_usd)
       SELECT $1, id, $2, $4, $5 FROM public.products WHERE org_id = $1 AND erp_sku = $3`,
      [orgId, listId, sku, min, price],
    );

  beforeAll(async () => {
    pool = newPool();
    a = await createTenant(pool);
    b = await createTenant(pool);
    orgs.push(a.orgId, b.orgId);
    listA = await insertList(a.orgId, "MAYOR");
    otherListA = await insertList(a.orgId, "OTRA");
    listB = await insertList(b.orgId, "MAYOR");

    for (const org of [a.orgId, b.orgId]) {
      await insertProduct(org, "BASE", 10);
      await insertProduct(org, "LISTA", 10);
      await insertProduct(org, "TRAMOS", 10);
      await insertProduct(org, "OFF", 10, false);
    }
    await listPrice(a.orgId, listA, "LISTA", 9);
    await listPrice(a.orgId, listA, "TRAMOS", 9);
    await tier(a.orgId, listA, "TRAMOS", 10, 8.5);
    await tier(a.orgId, listA, "TRAMOS", 50, 7);
    // Otra lista de A con un tramo más generoso: no debe filtrarse a los clientes de MAYOR.
    await tier(a.orgId, otherListA, "TRAMOS", 10, 1);
    // Los tramos de B no valen para A aunque el SKU coincida.
    await listPrice(b.orgId, listB, "TRAMOS", 2);
    await tier(b.orgId, listB, "TRAMOS", 1, 0.5);
    await tier(b.orgId, listB, "OFF", 1, 0.5);
  });

  afterAll(async () => {
    await cleanup(pool, orgs, []);
    await pool.end();
  });

  const price = async (listId: string | null, sku: string, quantity: number, orgId = a.orgId) =>
    (await service.priceLines(pool, orgId, listId, [{ sku, quantity }]))[0]!;

  it("sin lista: precio base y ningún tramo", async () => {
    const line = await price(null, "TRAMOS", 100);
    expect(line.price).toMatchObject({ unitPriceUsd: 10, source: "base", appliedTier: null });
    expect(line.price?.nextTier).toBeNull();
  });

  it("con lista y sin precio propio en ella: precio base", async () => {
    expect((await price(listA, "BASE", 1)).price).toMatchObject({
      unitPriceUsd: 10,
      source: "base",
    });
  });

  it("con precio en la lista: el de la lista", async () => {
    expect((await price(listA, "LISTA", 5)).price).toMatchObject({
      unitPriceUsd: 9,
      source: "list",
    });
  });

  it("aplica el tramo que corresponde a la cantidad y avisa del siguiente", async () => {
    const under = (await price(listA, "TRAMOS", 9)).price!;
    expect(under).toMatchObject({ unitPriceUsd: 9, source: "list" });
    expect(under.nextTier).toEqual({ minQuantity: 10, priceUsd: 8.5, missingQuantity: 1 });

    const mid = (await price(listA, "TRAMOS", 10)).price!;
    expect(mid).toMatchObject({ unitPriceUsd: 8.5, source: "tier" });
    expect(mid.nextTier).toEqual({ minQuantity: 50, priceUsd: 7, missingQuantity: 40 });

    const top = (await price(listA, "TRAMOS", 500)).price!;
    expect(top).toMatchObject({ unitPriceUsd: 7, source: "tier" });
    expect(top.nextTier).toBeNull();
  });

  it("los tramos de otra lista no se mezclan", async () => {
    expect((await price(otherListA, "TRAMOS", 10)).price?.unitPriceUsd).toBe(1);
    expect((await price(listA, "TRAMOS", 10)).price?.unitPriceUsd).toBe(8.5);
  });

  it("aislamiento entre organizaciones: una lista de B no aplica nada en A", async () => {
    // La lista (y sus tramos) de B consultada contra A: el SKU existe en A, pero no hay filas suyas.
    const line = await price(listB, "TRAMOS", 100);
    expect(line.price).toMatchObject({ unitPriceUsd: 10, source: "base", appliedTier: null });
  });

  it("productos inexistentes o inactivos salen como no disponibles y sin precio", async () => {
    const lines = await service.priceLines(pool, a.orgId, listA, [
      { sku: "NO-EXISTE", quantity: 1 },
      { sku: "OFF", quantity: 1 },
      { sku: "BASE", quantity: 2 },
    ]);
    expect(lines.map((l) => [l.sku, l.available])).toEqual([
      ["NO-EXISTE", false],
      ["OFF", false],
      ["BASE", true],
    ]);
    expect(lines[0]!.price).toBeNull();
    expect(lines[1]!.price).toBeNull();
  });

  it("devuelve las líneas en el orden pedido y precia cada cantidad por separado", async () => {
    const lines = await service.priceLines(pool, a.orgId, listA, [
      { sku: "TRAMOS", quantity: 50 },
      { sku: "LISTA", quantity: 1 },
      { sku: "TRAMOS", quantity: 1 },
    ]);
    expect(lines.map((l) => l.price?.unitPriceUsd)).toEqual([7, 9, 9]);
  });

  it("sin líneas no consulta nada", async () => {
    expect(await service.priceLines(pool, a.orgId, listA, [])).toEqual([]);
  });
});
