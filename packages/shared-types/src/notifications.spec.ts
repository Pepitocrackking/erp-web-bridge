import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  E164_PATTERN,
  NOTIFICATION_EVENTS,
  NOTIFICATION_TEMPLATES,
  maskPhone,
  normalizePhone,
  notificationTemplateSettingSchema,
  phoneSchema,
  renderTemplateBody,
  sanitizeTemplateParam,
  shortOrderId,
  templateNameSchema,
  templateSpec,
  templatesForEvent,
} from "./notifications";

describe("plantillas de WhatsApp", () => {
  it("las claves son únicas y los nombres cumplen las reglas de Meta", () => {
    const keys = NOTIFICATION_TEMPLATES.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
    const names = NOTIFICATION_TEMPLATES.map((t) => t.defaultName);
    expect(new Set(names).size).toBe(names.length);
    for (const t of NOTIFICATION_TEMPLATES) {
      expect(templateNameSchema.safeParse(t.defaultName).success).toBe(true);
      expect(t.key).toBe(`${t.event}_${t.audience}`);
    }
  });

  it("cada {{n}} del cuerpo corresponde a un parámetro, sin huecos ni sobras, y no hay saltos de línea", () => {
    for (const t of NOTIFICATION_TEMPLATES) {
      const used = [...t.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
      expect([...new Set(used)].sort()).toEqual(t.params.map((_, i) => i + 1));
      expect(t.body).not.toMatch(/[\r\n\t]/);
      expect(t.body.length).toBeLessThan(1024);
    }
  });

  it("todos los eventos tienen al menos una plantilla y ninguna plantilla es de un evento desconocido", () => {
    for (const e of NOTIFICATION_EVENTS) expect(templatesForEvent(e).length).toBeGreaterThan(0);
    for (const t of NOTIFICATION_TEMPLATES) expect(NOTIFICATION_EVENTS).toContain(t.event);
  });

  it("los destinatarios de cada evento son los previstos", () => {
    const audiences = (e: (typeof NOTIFICATION_EVENTS)[number]) =>
      templatesForEvent(e)
        .map((t) => t.audience)
        .sort();
    expect(audiences("order_received")).toEqual(["customer", "staff"]);
    expect(audiences("order_synced")).toEqual(["customer"]);
    expect(audiences("order_rejected")).toEqual(["customer", "staff"]);
    expect(audiences("access_approved")).toEqual(["customer"]);
    expect(audiences("agent_offline")).toEqual(["staff"]);
    expect(audiences("conversation_handoff")).toEqual(["staff"]);
  });

  it("templateSpec busca por clave y renderTemplateBody pone los parámetros", () => {
    const t = templateSpec("order_received_staff")!;
    expect(renderTemplateBody(t, ["Bodega Uno", "A1B2C3D4", "$ 12,30"])).toBe(
      "Nuevo pedido recibido en la tienda. Número de pedido: A1B2C3D4. Cliente: Bodega Uno. Total del pedido: $ 12,30. Revisa el detalle en el panel de administración.",
    );
    expect(templateSpec("nope")).toBeUndefined();
  });
});

describe("teléfonos", () => {
  it.each([
    ["+584141234567", "+584141234567"],
    [" +58 414-123.45 67 ", "+584141234567"],
    ["+58 (414) 123 4567", "+584141234567"],
    ["00584141234567", "+584141234567"],
    ["+14155552671", "+14155552671"],
  ])("normaliza %p", (raw, want) => {
    expect(normalizePhone(raw)).toBe(want);
    expect(E164_PATTERN.test(want)).toBe(true);
  });

  it.each([
    "",
    "04141234567",
    "584141234567",
    "+0584141234567",
    "+58414",
    "+5841412345678901",
    "abc",
    "+58 414 1234 56a7",
    "+58;DROP",
  ])("rechaza %p", (raw) => {
    expect(normalizePhone(raw)).toBeNull();
    expect(phoneSchema.safeParse(raw).success).toBe(false);
  });

  it("phoneSchema normaliza y maskPhone oculta el medio", () => {
    expect(phoneSchema.parse(" +58 414 1234567 ")).toBe("+584141234567");
    expect(maskPhone("+584141234567")).toBe("+58414***4567");
    expect(maskPhone("+1")).toBe("***");
  });
});

describe("parámetros y ajustes", () => {
  it("sanitizeTemplateParam quita saltos, tabuladores y espacios repetidos, recorta y nunca devuelve vacío", () => {
    expect(sanitizeTemplateParam("a\nb\t c    d")).toBe("a b c d");
    expect(sanitizeTemplateParam("   ")).toBe("-");
    expect(sanitizeTemplateParam("x".repeat(500))).toHaveLength(200);
    expect(sanitizeTemplateParam("ñandú 😀 ok")).toBe("ñandú 😀 ok");
  });

  it("shortOrderId toma 8 caracteres del UUID en mayúsculas", () => {
    expect(shortOrderId("a1b2c3d4-0000-4000-8000-000000000001")).toBe("A1B2C3D4");
  });

  it("los ajustes de plantilla validan clave, nombre e idioma", () => {
    const ok = {
      template_key: "order_synced_customer",
      enabled: true,
      template_name: "mi_plantilla_1",
      language: "es_ES",
    };
    expect(notificationTemplateSettingSchema.safeParse(ok).success).toBe(true);
    expect(
      notificationTemplateSettingSchema.safeParse({ ...ok, template_key: "otra" }).success,
    ).toBe(false);
    expect(
      notificationTemplateSettingSchema.safeParse({ ...ok, template_name: "Con Mayúsculas" })
        .success,
    ).toBe(false);
    expect(
      notificationTemplateSettingSchema.safeParse({ ...ok, language: "español" }).success,
    ).toBe(false);
  });
});

describe("el simulador de WhatsApp conoce las mismas plantillas", () => {
  // scripts/whatsapp-sim.mjs es JavaScript de Node y no puede importar este archivo: se comprueba por texto.
  const sim = readFileSync(join(__dirname, "../../../scripts/whatsapp-sim.mjs"), "utf8");
  it.each(NOTIFICATION_TEMPLATES.map((t) => [t.key, t.defaultName, t.body] as const))(
    "%s",
    (_key, name, body) => {
      expect(sim).toContain(`${name}: "${body}"`);
    },
  );
});
