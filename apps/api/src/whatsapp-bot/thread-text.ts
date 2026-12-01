import type { Out } from "./conversation/out";

/**
 * Cómo se ve en el panel lo que se dijo en una conversación: texto plano, sin el JSON de Meta. Funciones puras y
 * defensivas: el contenido viene de la base y de Meta, y un formato inesperado no debe romper la pantalla.
 */

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Lo que escribió o tocó el cliente. */
export function describeInbound(msgType: string, payload: unknown): string {
  const p = isRecord(payload) ? payload : {};
  if (msgType === "text" && isRecord(p.text) && typeof p.text.body === "string") return p.text.body;
  if (msgType === "interactive" && isRecord(p.interactive)) {
    const i = p.interactive;
    const reply = isRecord(i.button_reply)
      ? i.button_reply
      : isRecord(i.list_reply)
        ? i.list_reply
        : null;
    if (reply && typeof reply.title === "string") return `Tocó: «${reply.title}»`;
    if (reply && typeof reply.id === "string") return `Tocó: «${reply.id}»`;
  }
  return `[mensaje de tipo ${msgType}]`;
}

/** Lo que dijo el bot o la tienda, con los botones y las opciones a la vista. */
export function describeOut(out: unknown): string {
  if (!isRecord(out) || typeof out.text !== "string") return "[mensaje]";
  if (out.kind === "buttons" && Array.isArray(out.buttons)) {
    const titles = out.buttons.flatMap((b) =>
      isRecord(b) && typeof b.title === "string" ? [b.title] : [],
    );
    return titles.length ? `${out.text}\n[Botones: ${titles.join(" · ")}]` : out.text;
  }
  if (out.kind === "list" && Array.isArray(out.rows)) {
    const titles = out.rows.flatMap((r) =>
      isRecord(r) && typeof r.title === "string" ? [r.title] : [],
    );
    return titles.length ? `${out.text}\n[Lista: ${titles.join(" · ")}]` : out.text;
  }
  return out.text;
}

/** Resumen de una línea para la lista de conversaciones. */
export function previewOf(text: string, max = 80): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length <= max ? flat : `${chars.slice(0, max - 1).join("")}…`;
}

export type { Out };
