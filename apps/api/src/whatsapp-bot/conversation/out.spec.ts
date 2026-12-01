import { buttons, clip, list, text } from "./out";

describe("clip", () => {
  it("no toca lo que cabe y corta con «…» lo que no", () => {
    expect(clip("Aceite", 24)).toBe("Aceite");
    expect(clip("Aceite de oliva extra virgen premium", 24)).toBe("Aceite de oliva extra v…");
    expect(Array.from(clip("Aceite de oliva extra virgen premium", 24))).toHaveLength(24);
  });

  it("cuenta caracteres, no bytes: un emoji no se parte por la mitad", () => {
    const s = "🍎".repeat(30);
    const c = clip(s, 20);
    expect(Array.from(c)).toHaveLength(20);
    expect(c.endsWith("…")).toBe(true);
    expect(/\p{Cs}/u.test(c)).toBe(false); // ningún sustituto suelto: el emoji no se partió
  });
});

describe("builders respetan los límites de la Cloud API", () => {
  it("text: hasta 4096", () => {
    expect(text("hola")).toEqual({ kind: "text", text: "hola" });
    expect(Array.from(text("x".repeat(5000)).text)).toHaveLength(4096);
  });

  it("buttons: de 1 a 3, título hasta 20 y cuerpo hasta 1024", () => {
    const b = buttons("¿Qué quieres hacer?", [
      { id: "a", title: "Una opción con un título larguísimo" },
      { id: "b", title: "B" },
    ]);
    expect(b.buttons).toHaveLength(2);
    expect(Array.from(b.buttons[0].title).length).toBeLessThanOrEqual(20);
    expect(() => buttons("x", [])).toThrow();
    expect(() =>
      buttons("x", [
        { id: "1", title: "1" },
        { id: "2", title: "2" },
        { id: "3", title: "3" },
        { id: "4", title: "4" },
      ]),
    ).toThrow(/3/);
    expect(Array.from(buttons("y".repeat(2000), [{ id: "1", title: "1" }]).text)).toHaveLength(
      1024,
    );
  });

  it("list: hasta 10 filas, título 24, descripción 72, botón 20", () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      id: `r${i}`,
      title: `Producto número ${i} con nombre largo`,
      description: "d".repeat(200),
    }));
    const l = list("Elige", "Ver productos y precios", rows);
    expect(l.rows).toHaveLength(10);
    for (const r of l.rows) {
      expect(Array.from(r.title).length).toBeLessThanOrEqual(24);
      expect(Array.from(r.description ?? "").length).toBeLessThanOrEqual(72);
    }
    expect(Array.from(l.button).length).toBeLessThanOrEqual(20);
    expect(() => list("x", "y", [...rows, { id: "extra", title: "11" }])).toThrow(/10/);
    expect(() => list("x", "y", [])).toThrow();
  });

  it("los ids se conservan tal cual (hasta 200) y uno más largo es un error de programación", () => {
    expect(buttons("x", [{ id: "cat:Bebidas", title: "Bebidas" }]).buttons[0].id).toBe(
      "cat:Bebidas",
    );
    expect(() => buttons("x", [{ id: "z".repeat(201), title: "z" }])).toThrow(/200/);
  });

  it("ids repetidos en una misma lista son un error (WhatsApp lo rechaza)", () => {
    expect(() =>
      list("x", "y", [
        { id: "a", title: "A" },
        { id: "a", title: "B" },
      ]),
    ).toThrow(/repetid/);
  });
});
