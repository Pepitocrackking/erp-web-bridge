import { cartKey, cartScope } from "../lib/cart";
import { isOrgId, pickMembership, safeReturnPath } from "../lib/org-selection";
import {
  customerOrderStatus,
  formatOrderDate,
  parseOrderItems,
  parseOrdersPage,
  toMyOrder,
  type MyOrderRow,
} from "../lib/orders-history";

describe("customerOrderStatus (lo que ve el comprador)", () => {
  it.each([
    ["pending_sync", "Recibido", "info"],
    ["synced_to_erp", "En revisión", "info"],
    ["approved", "Aprobado", "success"],
    ["rejected", "Rechazado", "error"],
    ["cancelled", "Anulado", "neutral"],
    ["error", "Con problemas", "warning"],
  ])("%s -> %s", (status, label, tone) => {
    expect(customerOrderStatus(status, "Mi Proveedor")).toMatchObject({ label, tone });
  });

  it("nombra a la empresa y no habla de ERP ni de detalles técnicos", () => {
    for (const status of ["pending_sync", "synced_to_erp", "approved", "rejected", "error"]) {
      const view = customerOrderStatus(status, "Distribuidora Sol");
      expect(view.hint).toContain("Distribuidora Sol");
      expect(`${view.label} ${view.hint}`).not.toMatch(/ERP|SQL|sync|agente/i);
    }
  });

  it("un estado desconocido se muestra tal cual, sin explotar", () => {
    expect(customerOrderStatus("algo_nuevo", "X")).toEqual({
      label: "algo_nuevo",
      hint: "",
      tone: "neutral",
    });
  });
});

describe("formatOrderDate (hora de Caracas, UTC-4)", () => {
  it("convierte de UTC a Caracas", () => {
    expect(formatOrderDate("2026-11-30T18:05:00Z")).toBe("30 nov 2026, 14:05");
  });

  it("cruza el día y el año con el desfase", () => {
    expect(formatOrderDate("2027-01-01T02:30:00Z")).toBe("31 dic 2026, 22:30");
  });

  it("una fecha inválida da texto vacío, no «NaN»", () => {
    expect(formatOrderDate("ayer")).toBe("");
  });
});

describe("parseOrderItems", () => {
  it("lee líneas válidas y descarta lo que no encaja", () => {
    expect(
      parseOrderItems([
        { sku: "P1", quantity: 2, unit_price_usd: 4.5 },
        { sku: "", quantity: 1, unit_price_usd: 1 },
        { sku: "P2", quantity: 0, unit_price_usd: 1 },
        { sku: "P3", quantity: 1, unit_price_usd: -1 },
        { sku: "P4", quantity: "x", unit_price_usd: 1 },
        null,
        "texto",
      ]),
    ).toEqual([{ sku: "P1", quantity: 2, unit_price_usd: 4.5 }]);
  });

  it("algo que no es una lista da una lista vacía", () => {
    expect(parseOrderItems(null)).toEqual([]);
    expect(parseOrderItems({ sku: "P1" })).toEqual([]);
  });
});

describe("toMyOrder", () => {
  const row: MyOrderRow = {
    id: "8f14e45f-ceea-4e28-8d37-0b8e2a9a3c11",
    status: "synced_to_erp",
    total_usd: 40.2,
    exchange_rate_used: 36.5,
    erp_order_reference: null,
    created_at: "2026-11-30T18:05:00Z",
    items: [{ sku: "P00001", quantity: 10, unit_price_usd: 4.02 }],
  };

  it("usa los 8 primeros del id como referencia si el ERP aún no dio número", () => {
    expect(toMyOrder(row, "Sol", new Map()).reference).toBe("8f14e45f");
  });

  it("prefiere el número del ERP", () => {
    expect(
      toMyOrder({ ...row, erp_order_reference: "PW0000007" }, "Sol", new Map()).reference,
    ).toBe("PW0000007");
  });

  it("convierte a Bs con la tasa DEL PEDIDO, no la de hoy", () => {
    expect(toMyOrder(row, "Sol", new Map()).totalBs).toBe(1467.3); // 40,20 × 36,50
    expect(toMyOrder({ ...row, exchange_rate_used: 40 }, "Sol", new Map()).totalBs).toBe(1608);
  });

  it("pone el nombre del producto y calcula cada línea en centavos", () => {
    const order = toMyOrder(row, "Sol", new Map([["P00001", "Harina 1 kg"]]));
    expect(order.lines).toEqual([
      { sku: "P00001", name: "Harina 1 kg", quantity: 10, unitUsd: 4.02, lineUsd: 40.2 },
    ]);
  });

  it("si el producto ya no existe muestra el código", () => {
    expect(toMyOrder(row, "Sol", new Map()).lines[0]!.name).toBe("P00001");
  });
});

describe("parseOrdersPage", () => {
  it.each([
    ["3", 3],
    [["2", "9"], 2],
    [undefined, 1],
    ["0", 1],
    ["-1", 1],
    ["abc", 1],
    ["1.5", 1],
    ["999999999", 1],
  ])("%j -> %d", (raw, expected) => {
    expect(parseOrdersPage(raw)).toBe(expected);
  });
});

describe("selección de organización", () => {
  const orgs = [
    { orgId: "a", orgName: "A" },
    { orgId: "b", orgName: "B" },
  ];

  it("sin membresías no hay organización", () => {
    expect(pickMembership([], "a")).toBeNull();
  });

  it("usa la elegida si el usuario es miembro; si no, la más antigua", () => {
    expect(pickMembership(orgs, "b")?.orgId).toBe("b");
    expect(pickMembership(orgs, null)?.orgId).toBe("a");
    expect(pickMembership(orgs, undefined)?.orgId).toBe("a");
    // Una cookie con una organización de la que ya no es miembro NO se obedece.
    expect(pickMembership(orgs, "ajena")?.orgId).toBe("a");
  });

  it("solo se vuelve a una página conocida (sin redirecciones abiertas)", () => {
    expect(safeReturnPath("/pedidos")).toBe("/pedidos");
    expect(safeReturnPath("/admin")).toBe("/admin");
    for (const bad of [
      "https://malo.example",
      "//malo.example",
      "/admin/../x",
      "",
      null,
      undefined,
    ]) {
      expect(safeReturnPath(bad)).toBe("/catalogo");
    }
  });

  it("reconoce un UUID de organización", () => {
    expect(isOrgId("b0000000-0000-4000-8000-00000000000a")).toBe(true);
    expect(isOrgId("no-es-un-uuid")).toBe(false);
    expect(isOrgId("b0000000-0000-4000-8000-00000000000a'; drop")).toBe(false);
  });
});

describe("carrito por empresa", () => {
  it("el mismo usuario tiene un carrito distinto en cada empresa", () => {
    expect(cartKey(cartScope("u1", "orgA"))).not.toBe(cartKey(cartScope("u1", "orgB")));
    expect(cartKey(cartScope("u1", "orgA"))).not.toBe(cartKey(cartScope("u2", "orgA")));
  });
});
