import { Injectable } from "@nestjs/common";
import { DatabaseService } from "../database/database.module";
import type { StatusUpdate } from "./webhook-payload";

export type StoredDelivery = "failed" | "delivered" | "read";

/** Orden de los estados: uno nuevo solo reemplaza al guardado si lo supera. Un fallo nunca pisa «entregado» o «leído». */
const RANK: Record<StoredDelivery, number> = { failed: 1, delivered: 2, read: 3 };

/**
 * Meta manda los estados fuera de orden y repetidos (a veces `read` llega antes que `delivered`): el estado guardado
 * solo avanza. `sent` no se guarda: eso ya lo sabe `whatsapp_outbound.status`.
 */
export function shouldReplace(current: StoredDelivery | null, next: StoredDelivery): boolean {
  return RANK[next] > (current ? RANK[current] : 0);
}

@Injectable()
export class DeliveryStatusService {
  constructor(private readonly db: DatabaseService) {}

  /** Aplica los estados a los mensajes que enviamos. Devuelve cuántas filas cambiaron. Idempotente. */
  async apply(updates: StatusUpdate[]): Promise<number> {
    const rows = updates
      .filter((u) => u.status !== "sent")
      .map((u) => ({
        phone_number_id: u.phoneNumberId,
        wa_message_id: u.waMessageId,
        status: u.status,
        at: u.at ? u.at.toISOString() : null,
        code: u.code,
        title: u.title,
      }));
    if (rows.length === 0) return 0;
    // El rango se calcula en SQL con una sola sentencia: dos avisos simultáneos del mismo mensaje no se pisan, porque
    // el UPDATE vuelve a evaluar la condición sobre la fila ya bloqueada. Si el aviso trae el número que envió, debe
    // coincidir con el de la fila (un wamid ajeno no cambia nada).
    const res = await this.db.pool.query(
      `WITH r AS (
         SELECT DISTINCT ON (wa_message_id) *
           FROM jsonb_to_recordset($1::jsonb)
                AS x(phone_number_id text, wa_message_id text, status text, at timestamptz, code int, title text)
          ORDER BY wa_message_id,
                   CASE status WHEN 'read' THEN 3 WHEN 'delivered' THEN 2 ELSE 1 END DESC
       )
       UPDATE public.whatsapp_outbound o
          SET delivery_status = r.status,
              delivery_at     = COALESCE(r.at, now()),
              delivery_code   = CASE WHEN r.status = 'failed' THEN r.code ELSE NULL END,
              delivery_title  = CASE WHEN r.status = 'failed' THEN r.title ELSE NULL END
         FROM r
        WHERE o.wa_message_id = r.wa_message_id
          AND (r.phone_number_id IS NULL OR o.phone_number_id = r.phone_number_id)
          AND CASE r.status WHEN 'read' THEN 3 WHEN 'delivered' THEN 2 ELSE 1 END
              > CASE o.delivery_status WHEN 'read' THEN 3 WHEN 'delivered' THEN 2 WHEN 'failed' THEN 1 ELSE 0 END`,
      [JSON.stringify(rows)],
    );
    return res.rowCount ?? 0;
  }
}
