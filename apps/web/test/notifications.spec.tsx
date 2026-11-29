import { NOTIFICATION_TEMPLATES } from "@erp-web-bridge/shared-types";
import {
  STATUS_LABEL,
  consentLabel,
  logPhone,
  mergeTemplates,
  notificationErrorMessage,
  parsePhoneInput,
  parseTemplateInput,
} from "../lib/notifications";
import { accessErrorMessage } from "../lib/access";

describe("avisos por WhatsApp: lógica del panel", () => {
  it("parsePhoneInput normaliza y rechaza lo que no es internacional", () => {
    expect(parsePhoneInput(" +58 414-123.4567 ")).toEqual({ phone: "+584141234567" });
    expect(parsePhoneInput("00584141234567")).toEqual({ phone: "+584141234567" });
    for (const bad of ["", "04141234567", "584141234567", "+58", "abc"]) {
      expect(parsePhoneInput(bad)).toHaveProperty("error");
    }
  });

  it("parseTemplateInput valida nombre e idioma como Meta", () => {
    expect(parseTemplateInput(" mi_plantilla_1 ", " es_ES ")).toEqual({
      name: "mi_plantilla_1",
      language: "es_ES",
    });
    expect(parseTemplateInput("Mi Plantilla", "es")).toHaveProperty("error");
    expect(parseTemplateInput("ok", "español")).toHaveProperty("error");
    expect(parseTemplateInput("", "es")).toHaveProperty("error");
  });

  it("mergeTemplates trae todas las plantillas, con lo personalizado encima de lo por defecto", () => {
    const rows = mergeTemplates([
      {
        template_key: "order_synced_customer",
        enabled: false,
        template_name: "otra",
        language: "es_ES",
      },
      { template_key: "clave_desconocida", enabled: true, template_name: "x", language: "es" },
    ]);
    expect(rows).toHaveLength(NOTIFICATION_TEMPLATES.length);
    const synced = rows.find((r) => r.spec.key === "order_synced_customer")!;
    expect(synced).toMatchObject({
      enabled: false,
      templateName: "otra",
      language: "es_ES",
      custom: true,
    });
    const received = rows.find((r) => r.spec.key === "order_received_staff")!;
    expect(received).toMatchObject({
      enabled: true,
      templateName: "erp_bridge_nuevo_pedido",
      language: "es",
      custom: false,
    });
  });

  it("notificationErrorMessage traduce los códigos de la base y no filtra detalles", () => {
    expect(notificationErrorMessage({ code: "23505" })).toContain("ya está registrado");
    expect(notificationErrorMessage({ code: "23514" })).toContain("no es válido");
    expect(notificationErrorMessage({ code: "42501" })).toContain("permiso");
    expect(notificationErrorMessage({ message: "not_retryable" })).toContain("fallaron");
    expect(
      notificationErrorMessage({ code: "XX000", message: "relation secret does not exist" }),
    ).not.toContain("secret");
    expect(notificationErrorMessage(null)).toContain("No se pudo");
  });

  it("los estados y el consentimiento tienen texto, y el teléfono del registro va enmascarado", () => {
    for (const s of ["pending", "sending", "sent", "failed", "skipped", "expired"] as const) {
      expect(STATUS_LABEL[s].label).toBeTruthy();
    }
    expect(consentLabel({ revokedAt: null })).toBe("Con consentimiento");
    expect(consentLabel({ revokedAt: "2026-11-29T00:00:00Z" })).toBe("Consentimiento retirado");
    expect(logPhone("+584141234567")).toBe("+58414***4567");
  });

  it("pedir acceso: los errores del teléfono tienen mensaje", () => {
    expect(accessErrorMessage("invalid_phone")).toContain("teléfono");
    expect(accessErrorMessage("consent_required")).toContain("consentimiento");
  });
});
