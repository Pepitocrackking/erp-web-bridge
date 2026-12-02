import { channelLabel, contactSummary, toOrderRow } from "../lib/admin";
import { looksGeneric, parsePublicSettings, publicStoreUrl } from "../lib/public-settings";

const ID = "6f1c1c3a-2f7e-4c55-9d1b-0a7b8a5c9e11";

describe("parsePublicSettings", () => {
  it("activa con cliente genérico y guarda el teléfono en formato internacional", () => {
    expect(
      parsePublicSettings({ enabled: "on", customerId: ID, helpPhone: "0286-923 4567" }),
    ).toEqual({
      ok: true,
      value: { enabled: true, customerId: ID, helpPhone: "+582869234567" },
    });
  });

  it("apagado puede quedar sin cliente ni teléfono", () => {
    expect(parsePublicSettings({ enabled: null, customerId: "", helpPhone: "" })).toEqual({
      ok: true,
      value: { enabled: false, customerId: null, helpPhone: null },
    });
  });

  it("no se activa sin cliente genérico", () => {
    const r = parsePublicSettings({ enabled: "on", customerId: "", helpPhone: "" });
    expect(r).toMatchObject({ ok: false, field: "customer" });
  });

  it.each(["no-es-un-id", "123", "' OR 1=1 --", `${ID}x`])(
    "rechaza el cliente %p",
    (customerId) => {
      expect(parsePublicSettings({ enabled: null, customerId, helpPhone: "" })).toMatchObject({
        ok: false,
        field: "customer",
      });
    },
  );

  it.each(["123", "abc", "0112-1234567", "+0412"])("rechaza el teléfono %p", (helpPhone) => {
    expect(parsePublicSettings({ enabled: null, customerId: ID, helpPhone })).toMatchObject({
      ok: false,
      field: "phone",
    });
  });
});

describe("publicStoreUrl y looksGeneric", () => {
  it("arma la dirección sin barras de más", () => {
    expect(publicStoreUrl("https://tienda.example/", "bodega-1")).toBe(
      "https://tienda.example/pedir/bodega-1",
    );
  });
  it.each([
    ["CONSUMIDOR FINAL", true],
    ["Cliente de contado", true],
    ["Público general", true],
    ["Distribuidora Ñandú C.A.", false],
  ])("%s → %s", (name, expected) => expect(looksGeneric(name)).toBe(expected));
});

describe("pedidos del panel: canal y contacto", () => {
  const row = {
    id: "o1",
    customer_id: "c1",
    status: "pending_sync",
    total_usd: "10.5",
    exchange_rate_used: "40",
    erp_order_reference: null,
    error_detail: null,
    created_at: "2026-12-02T10:00:00Z",
  };

  it("un pedido de comprador no trae contacto y su canal es «web»", () => {
    const o = toOrderRow(row);
    expect(o).toMatchObject({
      channel: "web",
      contactName: null,
      contactPhone: null,
      contactDocument: null,
    });
    expect(contactSummary(o)).toBeNull();
  });

  it("un pedido público muestra nombre, teléfono y la cédula SIN entera", () => {
    const o = toOrderRow({
      ...row,
      channel: "web_public",
      contact_name: "María Pérez",
      contact_phone: "+584121234567",
      contact_document: "V12345678",
    });
    expect(o.contactDocument).toBe("V-••••5678");
    expect(contactSummary(o)).toBe("María Pérez · V-••••5678 · +584121234567");
    expect(JSON.stringify(o)).not.toContain("12345678");
  });

  it("las etiquetas de canal", () => {
    expect(channelLabel("web_public")).toBe("Pedido público");
    expect(channelLabel("staff")).toBe("Tomado por el vendedor");
    expect(channelLabel("whatsapp")).toBe("WhatsApp");
    expect(channelLabel("otro")).toBe("otro");
  });
});
