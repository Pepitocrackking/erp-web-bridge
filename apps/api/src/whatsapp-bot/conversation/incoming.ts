import type { Incoming } from "./types";

const MAX_TEXT = 1000;

function rec(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

/**
 * Traduce un mensaje entrante de Meta (tal como lo guarda `whatsapp_inbound.payload`) a lo que entiende el motor.
 *
 * Devuelve `null` para lo que NO merece respuesta: reacciones («👍» a un mensaje del bot) y avisos del sistema. Todo
 * lo demás que no es texto ni una opción tocada (fotos, audios, ubicación…) es `{ type: "other" }`: el bot explica
 * qué sí entiende.
 */
export function toIncoming(msgType: string, payload: unknown): Incoming | null {
  const p = rec(payload);
  if (msgType === "reaction" || msgType === "system" || msgType === "ephemeral") return null;
  if (!p) return { type: "other" };

  if (msgType === "text") {
    const body = rec(p.text)?.body;
    return typeof body === "string" && body.trim() !== ""
      ? { type: "text", text: body.slice(0, MAX_TEXT) }
      : { type: "other" };
  }

  if (msgType === "interactive") {
    const i = rec(p.interactive);
    const reply = rec(i?.button_reply) ?? rec(i?.list_reply);
    const id = reply?.id;
    return typeof id === "string" && id !== "" ? { type: "reply", id } : { type: "other" };
  }

  // Respuesta rápida de una plantilla (botón de un aviso): el texto del botón.
  if (msgType === "button") {
    const b = rec(p.button);
    const t =
      typeof b?.payload === "string" ? b.payload : typeof b?.text === "string" ? b.text : "";
    return t.trim() !== "" ? { type: "text", text: t.slice(0, MAX_TEXT) } : { type: "other" };
  }

  return { type: "other" };
}
