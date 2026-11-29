import { resolveUnitPrice, type ProductPricing } from "./index";

const pricing = (over: Partial<ProductPricing> = {}): ProductPricing => ({
  basePriceUsd: 10,
  listPriceUsd: null,
  tiers: [],
  ...over,
});

describe("resolveUnitPrice: lista y precio base", () => {
  it("sin lista ni tramos usa el precio base", () => {
    const r = resolveUnitPrice(pricing(), 3);
    expect(r).toEqual({
      unitPriceUsd: 10,
      source: "base",
      listPriceUsd: 10,
      appliedTier: null,
      nextTier: null,
    });
  });

  it("con precio de lista usa el de la lista, no el base", () => {
    const r = resolveUnitPrice(pricing({ listPriceUsd: 9 }), 1);
    expect(r.unitPriceUsd).toBe(9);
    expect(r.source).toBe("list");
    expect(r.listPriceUsd).toBe(9);
  });

  it("un precio de lista de 0 es válido y no cae al precio base", () => {
    const r = resolveUnitPrice(pricing({ listPriceUsd: 0 }), 1);
    expect(r.unitPriceUsd).toBe(0);
    expect(r.source).toBe("list");
  });
});

describe("resolveUnitPrice: tramos por volumen", () => {
  const tiers = [
    { minQuantity: 50, priceUsd: 7 },
    { minQuantity: 10, priceUsd: 8.5 },
    { minQuantity: 100, priceUsd: 6 },
  ];

  it("por debajo del primer tramo no aplica ninguno y avisa del siguiente", () => {
    const r = resolveUnitPrice(pricing({ listPriceUsd: 9, tiers }), 9);
    expect(r.unitPriceUsd).toBe(9);
    expect(r.source).toBe("list");
    expect(r.appliedTier).toBeNull();
    expect(r.nextTier).toEqual({ minQuantity: 10, priceUsd: 8.5, missingQuantity: 1 });
  });

  it("la cantidad exacta del umbral ya aplica el tramo (inclusive)", () => {
    const r = resolveUnitPrice(pricing({ listPriceUsd: 9, tiers }), 10);
    expect(r.unitPriceUsd).toBe(8.5);
    expect(r.source).toBe("tier");
    expect(r.appliedTier).toEqual({ minQuantity: 10, priceUsd: 8.5 });
    expect(r.nextTier).toEqual({ minQuantity: 50, priceUsd: 7, missingQuantity: 40 });
  });

  it("gana el tramo de mayor umbral que no pase de la cantidad, sin importar el orden recibido", () => {
    expect(resolveUnitPrice(pricing({ tiers }), 49).unitPriceUsd).toBe(8.5);
    expect(resolveUnitPrice(pricing({ tiers }), 50).unitPriceUsd).toBe(7);
    expect(resolveUnitPrice(pricing({ tiers }), 99).unitPriceUsd).toBe(7);
    expect(resolveUnitPrice(pricing({ tiers }), 100).unitPriceUsd).toBe(6);
    expect(resolveUnitPrice(pricing({ tiers }), 5000).unitPriceUsd).toBe(6);
  });

  it("en el último tramo no hay siguiente", () => {
    const r = resolveUnitPrice(pricing({ tiers }), 100);
    expect(r.appliedTier).toEqual({ minQuantity: 100, priceUsd: 6 });
    expect(r.nextTier).toBeNull();
  });

  it("los tramos reemplazan al precio de la lista y al base", () => {
    const base = resolveUnitPrice(pricing({ tiers }), 10);
    const list = resolveUnitPrice(pricing({ listPriceUsd: 9, tiers }), 10);
    expect(base.unitPriceUsd).toBe(8.5);
    expect(list.unitPriceUsd).toBe(8.5);
    expect(base.listPriceUsd).toBe(10);
    expect(list.listPriceUsd).toBe(9);
  });

  it("admite umbrales y cantidades decimales sin errores de coma flotante", () => {
    const t = [{ minQuantity: 0.3, priceUsd: 5 }];
    expect(resolveUnitPrice(pricing({ tiers: t }), 0.1 + 0.2).unitPriceUsd).toBe(5);
    expect(resolveUnitPrice(pricing({ tiers: t }), 0.29).unitPriceUsd).toBe(10);
    expect(resolveUnitPrice(pricing({ tiers: t }), 0.29).nextTier?.missingQuantity).toBe(0.01);
  });

  it("un tramo de 0 USD es un precio válido", () => {
    expect(
      resolveUnitPrice(pricing({ tiers: [{ minQuantity: 5, priceUsd: 0 }] }), 5).unitPriceUsd,
    ).toBe(0);
  });
});

describe("resolveUnitPrice: entradas inválidas", () => {
  it("rechaza cantidades no positivas o no finitas", () => {
    for (const q of [0, -1, NaN, Infinity]) {
      expect(() => resolveUnitPrice(pricing(), q)).toThrow(RangeError);
    }
  });

  it("rechaza precios negativos o no finitos en la base, la lista y los tramos", () => {
    expect(() => resolveUnitPrice(pricing({ basePriceUsd: -1 }), 1)).toThrow(RangeError);
    expect(() => resolveUnitPrice(pricing({ basePriceUsd: NaN }), 1)).toThrow(RangeError);
    expect(() => resolveUnitPrice(pricing({ listPriceUsd: -0.01 }), 1)).toThrow(RangeError);
    expect(() =>
      resolveUnitPrice(pricing({ tiers: [{ minQuantity: 5, priceUsd: -1 }] }), 1),
    ).toThrow(RangeError);
  });

  it("rechaza umbrales no positivos y umbrales repetidos (el precio sería ambiguo)", () => {
    expect(() =>
      resolveUnitPrice(pricing({ tiers: [{ minQuantity: 0, priceUsd: 1 }] }), 1),
    ).toThrow(RangeError);
    expect(() =>
      resolveUnitPrice(
        pricing({
          tiers: [
            { minQuantity: 5, priceUsd: 1 },
            { minQuantity: 5, priceUsd: 2 },
          ],
        }),
        1,
      ),
    ).toThrow(RangeError);
  });

  it("no modifica la lista de tramos recibida", () => {
    const tiers = [
      { minQuantity: 50, priceUsd: 7 },
      { minQuantity: 10, priceUsd: 8.5 },
    ];
    const copy = structuredClone(tiers);
    resolveUnitPrice(pricing({ tiers }), 20);
    expect(tiers).toEqual(copy);
  });
});
