import { randomUUID } from "node:crypto";
import {
  PUBLIC_ORDER_MAX_LINES,
  cleanPersonName,
  maskDocument,
  normalizeDocument,
  normalizeLocalPhone,
  publicCatalogQuerySchema,
  publicOrderInputSchema,
} from "./index";

// Un UUID distinto en cada corrida: sin literales que parezcan claves (gitleaks los marca).
const KEY = randomUUID();
const base = {
  document: "V-12.345.678",
  firstName: "María José",
  lastName: "Pérez",
  phone: "0412-1234567",
  items: [{ sku: "P1", quantity: 2 }],
  idempotencyKey: KEY,
};

describe("normalizeDocument", () => {
  it.each([
    ["V-12.345.678", "V12345678"],
    ["v12345678", "V12345678"],
    ["12345678", "V12345678"],
    [" 12.345.678 ", "V12345678"],
    ["J-30000001-1", "J300000011"],
    ["j300000011", "J300000011"],
    ["E-81234567", "E81234567"],
    ["G-20000001-0", "G200000010"],
  ])("%s → %s", (raw, expected) => expect(normalizeDocument(raw)).toBe(expected));

  it.each(["", "abc", "V-1234", "V-1234567890", "X-12345678", "12345678; DROP TABLE", "V--"])(
    "rechaza %j",
    (raw) => expect(normalizeDocument(raw)).toBeNull(),
  );
});

describe("maskDocument", () => {
  it("deja solo los últimos 4 dígitos", () => {
    expect(maskDocument("V12345678")).toBe("V-••••5678");
    expect(maskDocument("J300000011")).toBe("J-•••••0011");
  });
  it("no revienta con pocos dígitos", () => expect(maskDocument("V12345")).toBe("V-•2345"));
});

describe("normalizeLocalPhone", () => {
  it.each([
    ["0412-1234567", "+584121234567"],
    ["0412 123 45 67", "+584121234567"],
    ["(0286) 9234567", "+582869234567"],
    ["584121234567", "+584121234567"],
    ["+58 412 1234567", "+584121234567"],
    ["4121234567", "+584121234567"],
    ["+57 300 1234567", "+573001234567"],
  ])("%s → %s", (raw, expected) => expect(normalizeLocalPhone(raw)).toBe(expected));

  it.each([
    "",
    "123",
    "0112-1234567",
    "04121234",
    "abc",
    "0412-123456a",
    "+58 1 2345",
    "0412-12345678",
  ])("rechaza %j", (raw) => expect(normalizeLocalPhone(raw)).toBeNull());
});

describe("cleanPersonName", () => {
  it("acepta nombres con tildes, ñ, apóstrofo y guion", () => {
    expect(cleanPersonName("  María   José ")).toBe("María José");
    expect(cleanPersonName("D'Angelo")).toBe("D'Angelo");
    expect(cleanPersonName("Peña-Ruiz")).toBe("Peña-Ruiz");
  });
  it.each(["", "A", "Ana 2", "Ana😀", "<script>", "x".repeat(41), "-Ana"])("rechaza %j", (raw) =>
    expect(cleanPersonName(raw)).toBeNull(),
  );
  it("quita caracteres invisibles", () => expect(cleanPersonName("An​a")).toBe("Ana"));
});

describe("publicOrderInputSchema", () => {
  it("normaliza documento, teléfono y nombres", () => {
    const r = publicOrderInputSchema.parse(base);
    expect(r.document).toBe("V12345678");
    expect(r.phone).toBe("+584121234567");
    expect(r.firstName).toBe("María José");
  });

  it("exige nombre, apellido y teléfono siempre (no delata si la cédula existe)", () => {
    for (const k of ["firstName", "lastName", "phone", "document", "idempotencyKey"] as const) {
      const rest: Record<string, unknown> = { ...base };
      delete rest[k];
      expect(publicOrderInputSchema.safeParse(rest).success).toBe(false);
    }
  });

  it("no admite campos de más (precio, cliente, estado)", () => {
    for (const extra of [{ total_usd: 1 }, { customerId: KEY }, { status: "x" }, { price: 1 }]) {
      expect(publicOrderInputSchema.safeParse({ ...base, ...extra }).success).toBe(false);
    }
    expect(
      publicOrderInputSchema.safeParse({
        ...base,
        items: [{ sku: "P1", quantity: 1, unit_price_usd: 0.01 }],
      }).success,
    ).toBe(false);
  });

  it("acota líneas y cantidades", () => {
    const many = Array.from({ length: PUBLIC_ORDER_MAX_LINES + 1 }, (_, i) => ({
      sku: `S${i}`,
      quantity: 1,
    }));
    expect(publicOrderInputSchema.safeParse({ ...base, items: many }).success).toBe(false);
    expect(publicOrderInputSchema.safeParse({ ...base, items: [] }).success).toBe(false);
    for (const quantity of [0, -1, 1.5, 10_001]) {
      expect(
        publicOrderInputSchema.safeParse({ ...base, items: [{ sku: "P1", quantity }] }).success,
      ).toBe(false);
    }
  });

  it("admite el campo trampa `website` (vacío o lleno; la API decide qué hacer)", () => {
    expect(publicOrderInputSchema.parse({ ...base, website: "" }).website).toBe("");
    expect(publicOrderInputSchema.parse({ ...base, website: "http://spam" }).website).toBe(
      "http://spam",
    );
    expect(publicOrderInputSchema.safeParse({ ...base, website: "x".repeat(201) }).success).toBe(
      false,
    );
  });

  it("la clave de idempotencia debe ser un UUID", () => {
    expect(publicOrderInputSchema.safeParse({ ...base, idempotencyKey: "123" }).success).toBe(
      false,
    );
  });

  it("limpia la nota y rechaza una demasiado larga", () => {
    expect(publicOrderInputSchema.parse({ ...base, note: "  sin \n bolsa\u0007 " }).note).toBe(
      "sin bolsa",
    );
    expect(publicOrderInputSchema.safeParse({ ...base, note: "x".repeat(301) }).success).toBe(
      false,
    );
  });
});

describe("publicCatalogQuerySchema", () => {
  it("aplica valores por defecto y acota la página", () => {
    expect(publicCatalogQuerySchema.parse({})).toEqual({ page: 1, limit: 24 });
    expect(publicCatalogQuerySchema.parse({ page: "3", limit: "48", in_stock: "1" })).toEqual({
      page: 3,
      limit: 48,
      in_stock: true,
    });
    expect(publicCatalogQuerySchema.safeParse({ limit: "500" }).success).toBe(false);
    expect(publicCatalogQuerySchema.safeParse({ page: "0" }).success).toBe(false);
    expect(publicCatalogQuerySchema.safeParse({ otro: "x" }).success).toBe(false);
  });
});
