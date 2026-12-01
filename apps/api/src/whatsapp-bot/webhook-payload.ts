/**
 * Lectura defensiva del cuerpo que manda Meta al webhook. Meta puede añadir campos cuando quiera y un cuerpo
 * firmado igualmente puede venir incompleto, así que aquí no se lanza nada: lo que no se entiende se descarta y
 * el resto se aprovecha (un mensaje raro no debe hacer perder los demás de la misma petición).
 */

export interface InboundMessage {
  /** Identificador del número de la empresa que recibió el mensaje (de él sale la organización). */
  phoneNumberId: string;
  /** Id del mensaje en WhatsApp («wamid.…»): la clave de la idempotencia. */
  waMessageId: string;
  /** Teléfono de quien escribe, en E.164 con «+». */
  fromPhone: string;
  type: string;
  sentAt: Date | null;
  /** El mensaje tal como llegó. */
  message: Record<string, unknown>;
}

export interface ExtractedWebhook {
  /** El cuerpo no es un webhook de WhatsApp Business (o no tiene la forma esperada). */
  malformed: boolean;
  messages: InboundMessage[];
  /** Cuántos estados de entrega (entregado, leído…) traía: no se procesan, solo se cuentan. */
  statuses: number;
  /** Estados `failed`: Meta aceptó el mensaje pero no pudo entregarlo. Solo código y motivo, nunca teléfonos. */
  failedDeliveries: Array<{ code: number | null; title: string | null }>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

/** Meta manda el remitente como dígitos sin «+»: se pasa a E.164 y se descarta lo que no lo sea. */
function toE164(raw: string | null): string | null {
  if (raw === null || !/^[0-9]{8,15}$/.test(raw) || raw.startsWith("0")) return null;
  return `+${raw}`;
}

function parseSentAt(raw: unknown): Date | null {
  const s = typeof raw === "number" ? String(raw) : str(raw);
  if (s === null || !/^[0-9]{1,12}$/.test(s)) return null;
  const d = new Date(Number(s) * 1000);
  return Number.isNaN(d.getTime()) ? null : d;
}

const MAX_MESSAGE_ID_LENGTH = 255;

export function extractInboundMessages(body: unknown): ExtractedWebhook {
  const result: ExtractedWebhook = {
    malformed: false,
    messages: [],
    statuses: 0,
    failedDeliveries: [],
  };
  if (
    !isRecord(body) ||
    body.object !== "whatsapp_business_account" ||
    !Array.isArray(body.entry)
  ) {
    return { malformed: true, messages: [], statuses: 0, failedDeliveries: [] };
  }
  for (const entry of body.entry) {
    if (!isRecord(entry) || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      if (!isRecord(change) || change.field !== "messages" || !isRecord(change.value)) continue;
      const value = change.value;
      if (Array.isArray(value.statuses)) {
        result.statuses += value.statuses.length;
        for (const st of value.statuses) {
          if (!isRecord(st) || st.status !== "failed") continue;
          const err = Array.isArray(st.errors) && isRecord(st.errors[0]) ? st.errors[0] : {};
          result.failedDeliveries.push({
            code: typeof err.code === "number" ? err.code : null,
            title: str(err.title)?.slice(0, 200) ?? null,
          });
        }
      }
      const phoneNumberId = isRecord(value.metadata) ? str(value.metadata.phone_number_id) : null;
      if (!phoneNumberId || !Array.isArray(value.messages)) continue;
      for (const raw of value.messages) {
        if (!isRecord(raw)) continue;
        const waMessageId = str(raw.id);
        const fromPhone = toE164(str(raw.from));
        const type = str(raw.type);
        if (!waMessageId || waMessageId.length > MAX_MESSAGE_ID_LENGTH) continue;
        if (!fromPhone || !type || type.length > 40) continue;
        result.messages.push({
          phoneNumberId,
          waMessageId,
          fromPhone,
          type,
          sentAt: parseSentAt(raw.timestamp),
          message: raw,
        });
      }
    }
  }
  return result;
}
