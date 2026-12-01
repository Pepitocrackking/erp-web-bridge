import { toIncoming } from "./incoming";

describe("toIncoming", () => {
  it("texto", () => {
    expect(toIncoming("text", { text: { body: " hola " } })).toEqual({
      type: "text",
      text: " hola ",
    });
  });

  it("opción tocada de botón y de lista", () => {
    expect(
      toIncoming("interactive", {
        interactive: { type: "button_reply", button_reply: { id: "menu:order", title: "x" } },
      }),
    ).toEqual({ type: "reply", id: "menu:order" });
    expect(
      toIncoming("interactive", {
        interactive: { type: "list_reply", list_reply: { id: "sku:A1", title: "x" } },
      }),
    ).toEqual({ type: "reply", id: "sku:A1" });
  });

  it("respuesta rápida de una plantilla se trata como texto", () => {
    expect(toIncoming("button", { button: { text: "Ver pedido", payload: "pedido" } })).toEqual({
      type: "text",
      text: "pedido",
    });
  });

  it.each(["reaction", "system", "ephemeral"])("«%s» no merece respuesta", (t) => {
    expect(toIncoming(t, {})).toBeNull();
  });

  it.each([
    "image",
    "audio",
    "video",
    "document",
    "sticker",
    "location",
    "contacts",
    "unsupported",
    "order",
  ])("«%s» es otra cosa", (t) => {
    expect(toIncoming(t, { [t]: {} })).toEqual({ type: "other" });
  });

  it.each([
    ["texto vacío", "text", { text: { body: "   " } }],
    ["texto sin cuerpo", "text", {}],
    ["interactivo sin id", "interactive", { interactive: { button_reply: {} } }],
    ["cuerpo que no es objeto", "text", "texto"],
    ["nulo", "text", null],
  ])("malformado (%s) no lanza: es otra cosa", (_n, type, payload) => {
    expect(toIncoming(type, payload)).toEqual({ type: "other" });
  });

  it("un texto larguísimo se recorta (no se guarda ni se busca un párrafo entero)", () => {
    const r = toIncoming("text", { text: { body: "a".repeat(5000) } });
    expect(r).toMatchObject({ type: "text" });
    expect((r as { text: string }).text).toHaveLength(1000);
  });
});
