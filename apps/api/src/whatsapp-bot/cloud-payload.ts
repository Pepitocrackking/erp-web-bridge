import type { Out } from "./conversation/out";

/**
 * Cuerpos JSON de la Cloud API de WhatsApp para lo que dice el bot. Funciones puras: lo que entra es el mensaje
 * abstracto de `conversation/out.ts` (ya con los límites de WhatsApp aplicados) y lo que sale es lo que se manda a
 * `POST /{phone_number_id}/messages`.
 */

/** La Cloud API quiere el número solo con dígitos, sin «+». */
const digits = (phone: string): string => phone.replace(/^\+/, "");

const base = (to: string) => ({
  messaging_product: "whatsapp",
  recipient_type: "individual",
  to: digits(to),
});

/** Mensaje libre (texto, botones o lista): solo se admite dentro de la ventana de 24 h. */
export function freeformPayload(to: string, out: Out): Record<string, unknown> {
  switch (out.kind) {
    case "text":
      return { ...base(to), type: "text", text: { preview_url: false, body: out.text } };
    case "buttons":
      return {
        ...base(to),
        type: "interactive",
        interactive: {
          type: "button",
          body: { text: out.text },
          action: {
            buttons: out.buttons.map((b) => ({
              type: "reply",
              reply: { id: b.id, title: b.title },
            })),
          },
        },
      };
    case "list":
      return {
        ...base(to),
        type: "interactive",
        interactive: {
          type: "list",
          body: { text: out.text },
          action: {
            button: out.button,
            sections: [
              {
                rows: out.rows.map((r) => ({
                  id: r.id,
                  title: r.title,
                  ...(r.description ? { description: r.description } : {}),
                })),
              },
            ],
          },
        },
      };
  }
}

/** Mensaje de plantilla aprobada: el único que se admite fuera de la ventana de 24 h. */
export function templatePayload(
  to: string,
  template: { name: string; language: string; params: readonly string[] },
): Record<string, unknown> {
  return {
    ...base(to),
    type: "template",
    template: {
      name: template.name,
      language: { code: template.language },
      components:
        template.params.length === 0
          ? []
          : [
              {
                type: "body",
                parameters: template.params.map((text) => ({ type: "text", text })),
              },
            ],
    },
  };
}
