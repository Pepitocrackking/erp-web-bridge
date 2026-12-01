import { describeInbound, describeOut, previewOf } from "./thread-text";

describe("describeInbound", () => {
  it("texto, botón y lista", () => {
    expect(describeInbound("text", { text: { body: "hola" } })).toBe("hola");
    expect(
      describeInbound("interactive", {
        interactive: {
          type: "button_reply",
          button_reply: { id: "menu:order", title: "Hacer pedido" },
        },
      }),
    ).toBe("Tocó: «Hacer pedido»");
    expect(
      describeInbound("interactive", {
        interactive: { type: "list_reply", list_reply: { id: "cat:Aceites", title: "Aceites" } },
      }),
    ).toBe("Tocó: «Aceites»");
  });
  it("lo que no entiende no rompe: nombra el tipo", () => {
    expect(describeInbound("image", {})).toBe("[mensaje de tipo image]");
    expect(describeInbound("text", null)).toBe("[mensaje de tipo text]");
    expect(describeInbound("interactive", { interactive: 5 })).toBe(
      "[mensaje de tipo interactive]",
    );
  });
});

describe("describeOut", () => {
  it("texto tal cual; botones y listas muestran sus opciones", () => {
    expect(describeOut({ kind: "text", text: "Hola" })).toBe("Hola");
    expect(
      describeOut({
        kind: "buttons",
        text: "¿Seguimos?",
        buttons: [
          { id: "a", title: "Sí" },
          { id: "b", title: "No" },
        ],
      }),
    ).toBe("¿Seguimos?\n[Botones: Sí · No]");
    expect(
      describeOut({
        kind: "list",
        text: "Elige",
        button: "Ver",
        rows: [
          { id: "1", title: "Aceites" },
          { id: "2", title: "Harinas" },
        ],
      }),
    ).toBe("Elige\n[Lista: Aceites · Harinas]");
  });
  it("un cuerpo raro no rompe", () => {
    expect(describeOut(null)).toBe("[mensaje]");
    expect(describeOut({ kind: "text" })).toBe("[mensaje]");
  });
});

describe("previewOf", () => {
  it("junta espacios y recorta con «…»", () => {
    expect(previewOf("  a\n\n b  ")).toBe("a b");
    expect(previewOf("x".repeat(100), 10)).toBe(`${"x".repeat(9)}…`);
  });
});
