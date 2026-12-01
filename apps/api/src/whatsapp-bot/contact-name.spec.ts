import { cleanConsumerName } from "./contact-name";

describe("cleanConsumerName", () => {
  it.each([
    ["Ana Pérez", "Ana Pérez"],
    ["  maría   josé  ", "maría josé"],
    ["José-Luis O'Brien", "José-Luis O'Brien"],
    ["Ñandú Ünal", "Ñandú Ünal"],
    ["Juan 2", "Juan 2"],
    // Emojis, caracteres invisibles y de control se quitan en silencio.
    ["Ana 🌸", "Ana"],
    ["Carlos​ Díaz", "Carlos Díaz"],
    ["Pedro\n\tGómez", "Pedro Gómez"],
    ["Ana\u0000", "Ana"],
    ["x".repeat(60), "x".repeat(60)],
  ])("acepta y limpia %p -> %p", (raw, expected) => {
    expect(cleanConsumerName(raw)).toBe(expected);
  });

  it.each([
    ["vacío", ""],
    ["solo espacios", "   "],
    ["una letra", "A"],
    ["solo números", "1234"],
    ["solo emojis", "🌸🌸"],
    ["solo signos", "!!!"],
    ["61 caracteres (no se corta: se pide uno más corto)", "x".repeat(61)],
    ["etiquetas HTML", "<b>Ana</b>"],
    ["un script", "<script>alert(1)</script>"],
    ["punto y coma (inyección)", "Ana; DROP TABLE x"],
    ["comillas dobles", 'Ana "la jefa"'],
    ["barras", "Ana/Pérez"],
    ["llaves de plantilla", "{{1}} Pérez"],
  ])("rechaza %s", (_label, raw) => {
    expect(cleanConsumerName(raw)).toBeNull();
  });

  it("lo que no es texto se rechaza sin lanzar", () => {
    expect(cleanConsumerName(undefined as unknown as string)).toBeNull();
    expect(cleanConsumerName(42 as unknown as string)).toBeNull();
  });
});
