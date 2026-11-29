import { parseQuantity, parseUsd, pricingErrorMessage, validateTier } from "../lib/pricing-admin";

describe("parseUsd", () => {
  it("acepta enteros y hasta 2 decimales con punto o coma", () => {
    expect(parseUsd("8")).toBe(8);
    expect(parseUsd("8.5")).toBe(8.5);
    expect(parseUsd("8,50")).toBe(8.5);
    expect(parseUsd(" 0 ")).toBe(0);
    expect(parseUsd("1234567.89")).toBe(1234567.89);
  });

  it("rechaza negativos, 3 decimales, miles, texto y vacío", () => {
    for (const bad of [
      "",
      "-1",
      "1.234",
      "1.234,50",
      "abc",
      "1e3",
      "8,5,1",
      "NaN",
      "$5",
      "1 000",
    ]) {
      expect(parseUsd(bad)).toBeNull();
    }
  });

  it("rechaza importes absurdamente grandes", () => {
    expect(parseUsd("1000000001")).toBeNull();
    expect(parseUsd("9999999999999")).toBeNull();
  });
});

describe("parseQuantity", () => {
  it("exige mayor que 0", () => {
    expect(parseQuantity("10")).toBe(10);
    expect(parseQuantity("0,5")).toBe(0.5);
    expect(parseQuantity("0")).toBeNull();
    expect(parseQuantity("0,00")).toBeNull();
    expect(parseQuantity("-3")).toBeNull();
    expect(parseQuantity("2000000")).toBeNull();
  });
});

describe("validateTier", () => {
  const existing = [
    { minQuantity: 10, priceUsd: 8.5 },
    { minQuantity: 50, priceUsd: 7 },
  ];

  it("acepta un tramo coherente entre los existentes", () => {
    expect(validateTier(existing, { minQuantity: 25, priceUsd: 8 }, 9)).toBeNull();
    expect(validateTier(existing, { minQuantity: 100, priceUsd: 7 }, 9)).toBeNull(); // igual es válido
    expect(validateTier([], { minQuantity: 5, priceUsd: 9 }, 9)).toBeNull(); // igual a la lista
  });

  it("rechaza un tramo más caro que el precio de partida", () => {
    expect(validateTier([], { minQuantity: 5, priceUsd: 9.01 }, 9)).toMatch(/mayor que el precio/);
  });

  it("rechaza que el precio suba al aumentar la cantidad", () => {
    // 30 unidades a 9: ya con 10 unidades cuesta 8,5
    expect(validateTier(existing, { minQuantity: 30, priceUsd: 9 }, 10)).toMatch(/no puede subir/);
    // 5 unidades a 6: el de 10 unidades (8,5) costaría más
    expect(validateTier(existing, { minQuantity: 5, priceUsd: 6 }, 10)).toMatch(/no puede subir/);
  });

  it("compara en centavos sin errores de coma flotante", () => {
    expect(validateTier([], { minQuantity: 1, priceUsd: 0.3 }, 0.1 + 0.2)).toBeNull();
  });
});

describe("pricingErrorMessage", () => {
  it("traduce los códigos conocidos y no filtra mensajes internos", () => {
    expect(pricingErrorMessage({ code: "23505", message: "duplicate key value" })).toMatch(
      /repetidos/,
    );
    expect(pricingErrorMessage({ code: "23503" })).toMatch(/clientes asignados/);
    expect(pricingErrorMessage({ code: "42501" })).toMatch(/permiso/);
    const unknown = pricingErrorMessage({ code: "XX000", message: "secret internals" });
    expect(unknown).not.toMatch(/secret/);
    expect(pricingErrorMessage(null)).toBe(unknown);
  });
});
