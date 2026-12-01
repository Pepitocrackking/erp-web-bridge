import type {
  ConversationList,
  ConversationSummary,
  ConversationThread,
} from "@erp-web-bridge/shared-types";

/** Lo que el panel de conversaciones del bot lee y escribe en la API (el JWT de la sesión decide quién puede). */

export const HANDOFF_LABEL: Record<string, string> = {
  requested: "Pidió hablar con una persona",
  misses: "El bot no lo entendió dos veces",
  credit: "El pedido supera su crédito",
  blocked: "Su número necesita revisión",
};

export const STATUS_LABEL: Record<string, string> = {
  pending: "En cola",
  sending: "Enviando",
  sent: "Enviado",
  failed: "No se pudo enviar",
  expired: "Caducó sin enviarse",
  skipped: "Omitido por el límite",
};

/** Lo que Meta dice de la entrega de un mensaje del bot o de la tienda (✓ salió, ✓✓ llegó, leído, no se pudo entregar). */
export const DELIVERY_LABEL: Record<string, string> = {
  sent: "✓ enviado",
  delivered: "✓✓ entregado",
  read: "✓✓ leído",
  failed: "⚠ no se entregó",
};

/** Etiqueta del contacto: su nombre, o el teléfono si aún no se sabe quién es. */
export function contactLabel(c: Pick<ConversationSummary, "name" | "phone">): string {
  return c.name ?? c.phone;
}

export function contactKindLabel(kind: ConversationSummary["contactKind"]): string {
  return kind === "customer"
    ? "Comprador"
    : kind === "consumer"
      ? "Consumidor final"
      : "Sin registrar";
}

/** El teléfono de la URL (solo dígitos) o null si no lo es: lo que llega por `?phone=` no es de fiar. */
export function parsePhoneParam(raw: string | undefined): string | null {
  return raw !== undefined && /^[1-9][0-9]{7,14}$/.test(raw) ? raw : null;
}

/** Quita el «+» de un teléfono E.164 para ponerlo en una URL. */
export const phoneToDigits = (phone: string): string => phone.replace(/^\+/, "");

export async function fetchConversations(
  apiUrl: string,
  orgId: string,
  accessToken: string,
): Promise<ConversationList | null> {
  try {
    const res = await fetch(`${apiUrl}/v1/orgs/${orgId}/whatsapp/conversations`, {
      headers: { authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    return res.ok ? ((await res.json()) as ConversationList) : null;
  } catch {
    return null;
  }
}

export async function fetchThread(
  apiUrl: string,
  orgId: string,
  digits: string,
  accessToken: string,
): Promise<ConversationThread | null> {
  try {
    const res = await fetch(`${apiUrl}/v1/orgs/${orgId}/whatsapp/conversations/${digits}`, {
      headers: { authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    return res.ok ? ((await res.json()) as ConversationThread) : null;
  } catch {
    return null;
  }
}

/** El mensaje de error de la API, en una frase para la pantalla. */
export function apiErrorText(body: unknown, fallback: string): string {
  const message = (body as { message?: unknown } | null)?.message;
  if (typeof message === "string") return message;
  if (Array.isArray(message) && typeof message[0] === "string") return message[0];
  if (typeof message === "object" && message !== null) {
    const inner = (message as { message?: unknown }).message;
    if (typeof inner === "string") return inner;
  }
  return fallback;
}
