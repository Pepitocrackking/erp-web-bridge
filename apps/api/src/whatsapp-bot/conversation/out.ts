/**
 * Mensajes que el bot le dice a quien chatea, en abstracto (no el JSON de Meta): el envío de 18.4 los traduce a la
 * Cloud API. Los constructores aplican los límites de WhatsApp para que un nombre de producto largo nunca haga que
 * Meta rechace el mensaje entero.
 */

export interface OutButton {
  id: string;
  title: string;
}
export interface OutRow {
  id: string;
  title: string;
  description?: string;
}

export type Out =
  | { kind: "text"; text: string }
  | { kind: "buttons"; text: string; buttons: OutButton[] }
  | { kind: "list"; text: string; button: string; rows: OutRow[] };

export const LIMITS = {
  text: 4096,
  interactiveBody: 1024,
  buttonTitle: 20,
  maxButtons: 3,
  listButton: 20,
  rowTitle: 24,
  rowDescription: 72,
  maxRows: 10,
  id: 200,
} as const;

/** Recorta a `max` caracteres (no bytes) y marca el corte con «…». */
export function clip(value: string, max: number): string {
  const chars = Array.from(value);
  if (chars.length <= max) return value;
  return `${chars.slice(0, max - 1).join("")}…`;
}

function checkId(id: string): string {
  if (id.length === 0 || id.length > LIMITS.id) {
    throw new Error(`Un id interactivo debe tener de 1 a ${LIMITS.id} caracteres`);
  }
  return id;
}

export function text(body: string): Out & { kind: "text" } {
  return { kind: "text", text: clip(body, LIMITS.text) };
}

export function buttons(body: string, items: OutButton[]): Out & { kind: "buttons" } {
  if (items.length < 1 || items.length > LIMITS.maxButtons) {
    throw new Error(`Un mensaje con botones lleva de 1 a ${LIMITS.maxButtons} botones`);
  }
  return {
    kind: "buttons",
    text: clip(body, LIMITS.interactiveBody),
    buttons: items.map((b) => ({ id: checkId(b.id), title: clip(b.title, LIMITS.buttonTitle) })),
  };
}

export function list(body: string, button: string, rows: OutRow[]): Out & { kind: "list" } {
  if (rows.length < 1 || rows.length > LIMITS.maxRows) {
    throw new Error(`Una lista lleva de 1 a ${LIMITS.maxRows} filas`);
  }
  if (new Set(rows.map((r) => r.id)).size !== rows.length) {
    throw new Error("Una lista no admite ids repetidos");
  }
  return {
    kind: "list",
    text: clip(body, LIMITS.interactiveBody),
    button: clip(button, LIMITS.listButton),
    rows: rows.map((r) => ({
      id: checkId(r.id),
      title: clip(r.title, LIMITS.rowTitle),
      ...(r.description ? { description: clip(r.description, LIMITS.rowDescription) } : {}),
    })),
  };
}
