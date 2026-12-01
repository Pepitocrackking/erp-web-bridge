import { Injectable } from "@nestjs/common";
import { DatabaseService } from "../database/database.module";
import type { InboundMessage } from "./webhook-payload";

export interface IngestResult {
  /** Mensajes nuevos puestos en la cola. */
  accepted: number;
  /** Reintentos de Meta de mensajes que ya teníamos: no se duplican. */
  duplicates: number;
  /** Mensajes para un número que no pertenece a ninguna organización activa: se descartan. */
  unknown: number;
}

/**
 * Anota los mensajes entrantes en `whatsapp_inbound` y nada más: la petición del webhook tiene que terminar
 * enseguida (Meta reintenta si tarda o falla), así que aquí no se conversa ni se llama a otros servicios. El motor
 * de conversación (18.3) reclama después las filas `pending`.
 *
 * Idempotente: el id de mensaje de WhatsApp es único (`UNIQUE (wa_message_id)`), de modo que un reintento de Meta,
 * o dos peticiones simultáneas con el mismo mensaje, dejan una sola fila.
 */
@Injectable()
export class InboundService {
  constructor(private readonly db: DatabaseService) {}

  async ingest(messages: InboundMessage[]): Promise<IngestResult> {
    if (messages.length === 0) return { accepted: 0, duplicates: 0, unknown: 0 };

    const ids = [...new Set(messages.map((m) => m.phoneNumberId))];
    const known = await this.db.pool.query<{ phone_number_id: string }>(
      `SELECT n.phone_number_id
         FROM public.whatsapp_numbers n
         JOIN public.organizations o ON o.id = n.org_id AND o.is_active
        WHERE n.phone_number_id = ANY($1::text[])`,
      [ids],
    );
    const knownIds = new Set(known.rows.map((r) => r.phone_number_id));
    const mine = messages.filter((m) => knownIds.has(m.phoneNumberId));
    const unknown = messages.length - mine.length;
    if (mine.length === 0) return { accepted: 0, duplicates: 0, unknown };

    const rows = mine.map((m, ord) => ({
      ord, // el orden en que llegaron dentro de la petición
      phone_number_id: m.phoneNumberId,
      wa_message_id: m.waMessageId,
      from_phone: m.fromPhone,
      msg_type: m.type,
      payload: m.message,
      sent_at: m.sentAt ? m.sentAt.toISOString() : null,
    }));
    const inserted = await this.db.pool.query<{ wa_message_id: string }>(
      `INSERT INTO public.whatsapp_inbound
         (org_id, phone_number_id, wa_message_id, from_phone, msg_type, payload, sent_at)
       SELECT n.org_id, r.phone_number_id, r.wa_message_id, r.from_phone, r.msg_type, r.payload, r.sent_at
         FROM jsonb_to_recordset($1::jsonb) AS r(
                ord int, phone_number_id text, wa_message_id text, from_phone text,
                msg_type text, payload jsonb, sent_at timestamptz)
         JOIN public.whatsapp_numbers n ON n.phone_number_id = r.phone_number_id
        ORDER BY r.ord
       ON CONFLICT (wa_message_id) DO NOTHING
       RETURNING wa_message_id`,
      [JSON.stringify(rows)],
    );
    const accepted = inserted.rowCount ?? 0;
    return { accepted, duplicates: mine.length - accepted, unknown };
  }
}
