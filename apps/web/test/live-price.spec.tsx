import type { ProductPricing } from "@erp-web-bridge/shared-types";
import { liveQuote, parseQuantityInput } from "../lib/live-price";

const pricing: ProductPricing = {
  basePriceUsd: 5,
  listPriceUsd: 4.23,
  tiers: [
    { minQuantity: 10, priceUsd: 4.02 },
    { minQuantity: 50, priceUsd: 3.81 },
  ],
};
const RATE = 36.5;

describe("parseQuantityInput", () => {
  it.each([
    ["1", 1],
    [" 12 ", 12],
    ["1000000", 1_000_000],
  ])("acepta %j", (text, expected) => {
    expect(parseQuantityInput(text)).toBe(expected);
  });

  it.each(["", "  ", "0", "-3", "2,5", "2.5", "abc", "1e2", "1000001", "NaN", "Infinity"])(
    "rechaza %j",
    (text) => {
      expect(parseQuantityInput(text)).toBeNull();
    },
  );
});

describe("liveQuote", () => {
  it("cantidad inválida o vacía: sin cotización", () => {
    expect(liveQuote(pricing, RATE, "")).toBeNull();
    expect(liveQuote(pricing, RATE, "0")).toBeNull();
    expect(liveQuote(pricing, RATE, "2,5")).toBeNull();
  });

  it("por debajo del primer tramo cobra el precio de la lista y avisa cuánto falta", () => {
    const q = liveQuote(pricing, RATE, "9")!;
    expect(q.unitUsd).toBe(4.23);
    expect(q.lineUsd).toBe(38.07);
    expect(q.lineBs).toBe(1389.56); // 38,07 × 36,5 = 1389,555 → mitad hacia arriba
    expect(q.appliedNote).toBeNull();
    expect(q.nextNote).toBe("Compra 1 más y paga $ 4,02 c/u");
  });

  it("el umbral del tramo es inclusivo (10 unidades ya pagan el tramo)", () => {
    const q = liveQuote(pricing, RATE, "10")!;
    expect(q.unitUsd).toBe(4.02);
    expect(q.lineUsd).toBe(40.2);
    expect(q.appliedNote).toBe("Con 10 unidades pagas $ 4,02 c/u: ahorras $ 2,10");
    expect(q.nextNote).toBe("Compra 40 más y paga $ 3,81 c/u");
  });

  it("en el último tramo no hay siguiente", () => {
    const q = liveQuote(pricing, RATE, "50")!;
    expect(q.unitUsd).toBe(3.81);
    expect(q.lineUsd).toBe(190.5);
    expect(q.appliedNote).toBe("Con 50 unidades pagas $ 3,81 c/u: ahorras $ 21,00");
    expect(q.nextNote).toBeNull();
  });

  it("sin tramos (personal o lista sin volumen) usa el precio base", () => {
    const q = liveQuote({ basePriceUsd: 5, tiers: [] }, RATE, "3")!;
    expect(q.unitUsd).toBe(5);
    expect(q.lineUsd).toBe(15);
    expect(q.appliedNote).toBeNull();
    expect(q.nextNote).toBeNull();
  });

  it("un tramo que no abarata no presume ahorro", () => {
    const q = liveQuote(
      { basePriceUsd: 5, listPriceUsd: 4, tiers: [{ minQuantity: 2, priceUsd: 4 }] },
      RATE,
      "2",
    )!;
    expect(q.appliedNote).toBeNull();
  });

  it("coincide con el motor y con la línea del carrito (misma regla que la API)", () => {
    const { resolveUnitPrice, lineTotalUsd } = jest.requireActual(
      "@erp-web-bridge/shared-types",
    ) as typeof import("@erp-web-bridge/shared-types");
    for (const n of [1, 9, 10, 11, 49, 50, 51, 999]) {
      const q = liveQuote(pricing, RATE, String(n))!;
      const unit = resolveUnitPrice(pricing, n).unitPriceUsd;
      expect(q.unitUsd).toBe(unit);
      expect(q.lineUsd).toBe(lineTotalUsd(unit, n));
    }
  });
});
