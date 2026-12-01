import { shouldReplace } from "./delivery-status";

describe("shouldReplace (el estado de entrega nunca retrocede)", () => {
  it("sin estado previo se acepta cualquiera de los tres", () => {
    expect(shouldReplace(null, "failed")).toBe(true);
    expect(shouldReplace(null, "delivered")).toBe(true);
    expect(shouldReplace(null, "read")).toBe(true);
  });

  it("avanza: entregado y leído mejoran, y entregado corrige un fallo", () => {
    expect(shouldReplace("delivered", "read")).toBe(true);
    expect(shouldReplace("failed", "delivered")).toBe(true);
    expect(shouldReplace("failed", "read")).toBe(true);
  });

  it("no retrocede ni se repite (llegan fuera de orden y duplicados)", () => {
    expect(shouldReplace("read", "delivered")).toBe(false);
    expect(shouldReplace("read", "failed")).toBe(false);
    expect(shouldReplace("delivered", "failed")).toBe(false);
    expect(shouldReplace("delivered", "delivered")).toBe(false);
    expect(shouldReplace("failed", "failed")).toBe(false);
  });
});
