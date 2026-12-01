import { loadConversation } from "./load-conversation";

describe("loadConversation", () => {
  it("lee una conversación válida tal cual", () => {
    const c = loadConversation({
      state: "cart",
      mode: "bot",
      misses: 1,
      context: {
        cart: [{ sku: "A1", name: "Aceite", quantity: 3 }],
        offset: 8,
        category: "Aceites",
      },
    });
    expect(c).toEqual({
      state: "cart",
      mode: "bot",
      misses: 1,
      context: {
        cart: [{ sku: "A1", name: "Aceite", quantity: 3 }],
        offset: 8,
        category: "Aceites",
      },
    });
  });

  it("un estado desconocido vuelve al menú, pero conserva el pedido", () => {
    const c = loadConversation({
      state: "paso-de-una-version-vieja",
      mode: "bot",
      misses: 0,
      context: { cart: [{ sku: "A1", name: "Aceite", quantity: 3 }] },
    });
    expect(c.state).toBe("menu");
    expect(c.context.cart).toHaveLength(1);
  });

  it.each([null, undefined, 5, "texto", [], { cart: "no" }, { cart: [null, 1, "x", {}] }])(
    "un contexto raro (%p) no lanza y deja un pedido vacío",
    (context) => {
      expect(
        loadConversation({ state: "menu", mode: "bot", misses: 0, context }).context.cart,
      ).toEqual([]);
    },
  );

  it("descarta líneas con cantidades inválidas y no se fía de precios que alguien haya metido a mano", () => {
    const c = loadConversation({
      state: "cart",
      mode: "bot",
      misses: 0,
      context: {
        cart: [
          { sku: "A1", name: "ok", quantity: 2, unitPriceUsd: 0.01, price: 1 },
          { sku: "A2", name: "decimal", quantity: 1.5 },
          { sku: "A3", name: "cero", quantity: 0 },
          { sku: "A4", name: "negativa", quantity: -2 },
          { sku: "", name: "sin sku", quantity: 1 },
        ],
      },
    });
    expect(c.context.cart).toEqual([{ sku: "A1", name: "ok", quantity: 2 }]);
    expect(JSON.stringify(c)).not.toMatch(/price|unitPrice/i);
  });

  it("modo y malentendidos inválidos se normalizan", () => {
    expect(
      loadConversation({ state: "menu", mode: "raro", misses: -3, context: {} }),
    ).toMatchObject({
      mode: "bot",
      misses: 0,
    });
    expect(loadConversation({ state: "menu", mode: "human", misses: 0, context: {} }).mode).toBe(
      "human",
    );
  });
});
