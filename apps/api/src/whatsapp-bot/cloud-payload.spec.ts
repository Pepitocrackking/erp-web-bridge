import { freeformPayload, templatePayload } from "./cloud-payload";
import { buttons, list, text } from "./conversation/out";

/** Para leer el JSON de un mensaje sin repetir `any`. */
interface Deep {
  [key: string]: Deep;
}

const TO = "+584141234567";

describe("freeformPayload", () => {
  it("texto: número solo con dígitos y sin vista previa de enlaces", () => {
    expect(freeformPayload(TO, text("Hola"))).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "584141234567",
      type: "text",
      text: { preview_url: false, body: "Hola" },
    });
  });

  it("botones: cada uno es una respuesta con su id y título", () => {
    const p = freeformPayload(
      TO,
      buttons("¿Seguimos?", [
        { id: "yes", title: "Sí" },
        { id: "no", title: "No" },
      ]),
    ) as unknown as Deep;
    expect(p.type).toBe("interactive");
    expect(p.interactive.type).toBe("button");
    expect(p.interactive.body).toEqual({ text: "¿Seguimos?" });
    expect(p.interactive.action.buttons).toEqual([
      { type: "reply", reply: { id: "yes", title: "Sí" } },
      { type: "reply", reply: { id: "no", title: "No" } },
    ]);
  });

  it("lista: una sección con las filas y la descripción solo si existe", () => {
    const p = freeformPayload(
      TO,
      list("Elige", "Ver", [
        { id: "a", title: "A", description: "uno" },
        { id: "b", title: "B" },
      ]),
    ) as unknown as Deep;
    expect(p.interactive.type).toBe("list");
    expect(p.interactive.action.button).toBe("Ver");
    expect(p.interactive.action.sections).toEqual([
      {
        rows: [
          { id: "a", title: "A", description: "uno" },
          { id: "b", title: "B" },
        ],
      },
    ]);
  });
});

describe("templatePayload", () => {
  it("lleva el nombre, el idioma y los parámetros posicionales", () => {
    const p = templatePayload(TO, {
      name: "erp_bridge_reanudar_chat",
      language: "es",
      params: ["Mi Tienda"],
    }) as unknown as Deep;
    expect(p.type).toBe("template");
    expect(p.to).toBe("584141234567");
    expect(p.template).toEqual({
      name: "erp_bridge_reanudar_chat",
      language: { code: "es" },
      components: [{ type: "body", parameters: [{ type: "text", text: "Mi Tienda" }] }],
    });
  });

  it("sin parámetros no manda componentes", () => {
    const p = templatePayload(TO, { name: "x", language: "es", params: [] }) as unknown as Deep;
    expect(p.template.components).toEqual([]);
  });
});
