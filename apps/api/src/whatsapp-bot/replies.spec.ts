import { blockedReply, invalidNameReply, unknownReply, welcomeConsumerReply } from "./replies";

const store = { name: "Distribuidora Sol", slug: "sol" };

describe("respuestas fijas del bot", () => {
  it("un desconocido que puede registrarse como consumidor: se le pide el nombre", () => {
    const r = unknownReply({ store, canRegister: true, registerUrl: "https://web.example.com" });
    expect(r).toContain("Distribuidora Sol");
    expect(r.toLowerCase()).toContain("nombre");
    // Un solo paso: nada de pedirle cédula ni correo.
    expect(r.toLowerCase()).not.toContain("cédula");
    expect(r.toLowerCase()).not.toContain("correo");
  });

  it("un desconocido que no puede: se le da el enlace de registro", () => {
    const r = unknownReply({ store, canRegister: false, registerUrl: "https://web.example.com" });
    expect(r).toContain("https://web.example.com/registro");
    expect(r).toContain("Distribuidora Sol");
  });

  it("sin dirección pública configurada no inventa un enlace", () => {
    const r = unknownReply({ store, canRegister: false, registerUrl: null });
    expect(r).not.toContain("http");
    expect(r.toLowerCase()).toContain("tienda");
  });

  it("un nombre inválido se explica sin culpar", () => {
    const r = invalidNameReply();
    expect(r.toLowerCase()).toContain("nombre");
    expect(r.length).toBeLessThan(200);
  });

  it("la bienvenida usa el nombre y recuerda que se paga en la tienda", () => {
    const r = welcomeConsumerReply({ store, name: "Ana" });
    expect(r).toContain("Ana");
    expect(r.toLowerCase()).toContain("pagas en la tienda");
  });

  it.each(["inactive_customer", "ambiguous_phone", "consumers_disabled"] as const)(
    "bloqueado (%s): explica y remite a una persona, sin datos internos",
    (reason) => {
      const r = blockedReply({ store, reason, registerUrl: "https://web.example.com" });
      expect(r).toContain("Distribuidora Sol");
      expect(r.toLowerCase()).toMatch(/persona|tienda/);
      expect(r).not.toMatch(/uuid|org_id|customer_id/i);
    },
  );

  it("ningún texto es más largo que el límite cómodo de un mensaje de WhatsApp", () => {
    const all = [
      unknownReply({ store, canRegister: true, registerUrl: "https://web.example.com" }),
      unknownReply({ store, canRegister: false, registerUrl: "https://web.example.com" }),
      invalidNameReply(),
      welcomeConsumerReply({ store, name: "Ana" }),
      blockedReply({ store, reason: "ambiguous_phone", registerUrl: null }),
    ];
    for (const t of all) expect(t.length).toBeLessThanOrEqual(600);
  });
});
