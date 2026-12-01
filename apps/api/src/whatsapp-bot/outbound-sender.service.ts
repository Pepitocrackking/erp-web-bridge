import { Inject, Injectable, Logger } from "@nestjs/common";
import { sanitizeTemplateParam } from "@erp-web-bridge/shared-types";
import { APP_CONFIG, type AppConfig } from "../config";
import { DatabaseService } from "../database/database.module";
import { CHAT_CLIENT, type ChatClient } from "./chat-client";
import type { Out } from "./conversation/out";
import { decideDelivery, retryDelaySeconds, type Author } from "./send-policy";

/** Un envío en curso que lleva más de esto sin cerrarse se da por perdido (la función murió) y vuelve a la cola. */
const STUCK_SENDING_SECONDS = 120;
const MAX_PHONES_PER_PASS = 20;
const MAX_MESSAGES_PER_PHONE = 10;

interface OutboundRow {
  id: string;
  org_id: string;
  phone: string;
  kind: string;
  body: Out;
  author: Author;
  attempts: number;
  created_at: Date;
  phone_number_id: string | null;
  last_inbound_at: Date | null;
  store_name: string;
}

export interface SendPassResult {
  sent: number;
  /** Fallaron para siempre (o agotaron sus intentos). */
  failed: number;
  /** Fallaron ahora y se reintentan más tarde. */
  retried: number;
  /** Ya no tenían sentido (caducó una respuesta del bot) o rebasaron el tope por hora. */
  dropped: number;
}

type Outcome = keyof SendPassResult;

/**
 * Envía por la Cloud API lo que el bot dejó en `whatsapp_outbound`.
 *
 *  - Los mensajes de un teléfono salen de UNO en UNO y en orden (el menú nunca llega antes que la confirmación): el
 *    reclamo solo entrega la fila más antigua que sigue viva de cada teléfono, y nunca si otra del mismo teléfono está
 *    enviándose. Dos pasadas a la vez (tick + disparo inmediato) no se pisan.
 *  - Dentro de la ventana de 24 h sale el contenido (texto, botones o lista); fuera de ella, la plantilla de
 *    reapertura (solo si lo escribió una persona; ver `send-policy.ts`).
 *  - Un fallo transitorio se reintenta con espera creciente y, mientras espera, detiene lo siguiente del mismo
 *    teléfono para no desordenar. Un fallo permanente (token vencido, plantilla inexistente, número inválido) cierra
 *    el mensaje.
 *  - Es «al menos una vez»: si la función muere justo entre el POST a Meta y anotar el resultado, el mensaje vuelve a
 *    la cola y sale otra vez. Es preferible a perderlo (un menú repetido no hace daño).
 */
@Injectable()
export class OutboundSender {
  private readonly log = new Logger(OutboundSender.name);

  constructor(
    private readonly db: DatabaseService,
    @Inject(CHAT_CLIENT) private readonly client: ChatClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** `orgId` restringe la pasada a una organización (las pruebas; el tick las atiende todas). */
  async run(opts: { orgId?: string } = {}): Promise<SendPassResult> {
    const result: SendPassResult = { sent: 0, failed: 0, retried: 0, dropped: 0 };
    await this.db.pool.query(
      `UPDATE public.whatsapp_outbound SET status = 'pending'
        WHERE status = 'sending' AND claimed_at < now() - make_interval(secs => $1)`,
      [STUCK_SENDING_SECONDS],
    );
    // Sin credenciales no se reclama nada: lo pendiente espera (las respuestas del bot caducan solas).
    if (!this.client.isConfigured()) return result;

    const { rows: keys } = await this.db.pool.query<{ org_id: string; phone: string }>(
      `SELECT org_id, phone
         FROM public.whatsapp_outbound
        WHERE status = 'pending' AND next_attempt_at <= now()
          AND ($2::uuid IS NULL OR org_id = $2)
        GROUP BY org_id, phone
        ORDER BY min(id)
        LIMIT $1`,
      [MAX_PHONES_PER_PASS, opts.orgId ?? null],
    );
    for (const key of keys) {
      for (let i = 0; i < MAX_MESSAGES_PER_PHONE; i += 1) {
        const row = await this.claim(key.org_id, key.phone);
        if (!row) break;
        const outcome = await this.deliver(row);
        result[outcome] += 1;
        if (outcome === "retried") break; // el siguiente espera a que este salga
      }
    }
    return result;
  }

  /** Reclama la fila más antigua viva del teléfono, si ya toca y no hay otra enviándose. */
  private async claim(orgId: string, phone: string): Promise<OutboundRow | null> {
    const { rows } = await this.db.pool.query<OutboundRow>(
      `UPDATE public.whatsapp_outbound ob
          SET status = 'sending', attempts = ob.attempts + 1, claimed_at = now()
        WHERE ob.id = (
                SELECT o.id FROM public.whatsapp_outbound o
                 WHERE o.org_id = $1 AND o.phone = $2
                   AND o.status = 'pending' AND o.next_attempt_at <= now()
                   AND NOT EXISTS (
                     SELECT 1 FROM public.whatsapp_outbound p
                      WHERE p.org_id = o.org_id AND p.phone = o.phone
                        AND p.status IN ('pending', 'sending') AND p.id < o.id)
                 ORDER BY o.id
                 LIMIT 1
                   FOR UPDATE SKIP LOCKED)
        RETURNING ob.id, ob.org_id, ob.phone, ob.kind, ob.body, ob.author, ob.attempts, ob.created_at,
                  coalesce(
                    ob.phone_number_id,
                    (SELECT CASE WHEN count(*) = 1 THEN min(n.phone_number_id) END
                       FROM public.whatsapp_numbers n WHERE n.org_id = ob.org_id)
                  ) AS phone_number_id,
                  (SELECT c.last_inbound_at FROM public.whatsapp_conversations c
                    WHERE c.org_id = ob.org_id AND c.phone = ob.phone) AS last_inbound_at,
                  (SELECT org.name FROM public.organizations org WHERE org.id = ob.org_id) AS store_name`,
      [orgId, phone],
    );
    return rows[0] ?? null;
  }

  private async deliver(row: OutboundRow): Promise<Outcome> {
    const delivery = decideDelivery({
      author: row.author,
      createdAt: row.created_at,
      lastInboundAt: row.last_inbound_at,
      now: new Date(),
    });
    if (delivery.mode === "expire") {
      await this.finish(row.id, "expired", { error: delivery.reason });
      return "dropped";
    }
    if (row.author === "bot" && (await this.overHourlyCap(row))) {
      await this.finish(row.id, "skipped", {
        error: `Tope de ${this.config.whatsapp.botOutboundPerHour} mensajes por hora a este teléfono`,
      });
      return "dropped";
    }
    if (!row.phone_number_id) {
      await this.finish(row.id, "failed", {
        error: "No se sabe por qué número enviar (la organización no tiene uno, o tiene varios)",
      });
      return "failed";
    }

    const w = this.config.whatsapp;
    const res =
      delivery.mode === "freeform"
        ? await this.client.sendFreeform({
            phoneNumberId: row.phone_number_id,
            to: row.phone,
            out: row.body,
          })
        : await this.client.sendTemplate({
            phoneNumberId: row.phone_number_id,
            to: row.phone,
            name: w.reopenTemplate,
            language: w.reopenLanguage,
            params: [sanitizeTemplateParam(row.store_name)],
          });
    if (res.ok) {
      await this.finish(row.id, "sent", {
        messageId: res.providerMessageId,
        viaTemplate: delivery.mode === "template",
      });
      return "sent";
    }
    if (res.permanent || row.attempts >= w.maxAttempts) {
      this.log.warn(
        `Mensaje ${row.id} fallido${res.permanent ? "" : " (intentos agotados)"}: ${res.error}`,
      );
      await this.finish(row.id, "failed", { error: res.error });
      return "failed";
    }
    const wait = Math.max(res.retryAfterSeconds ?? 0, retryDelaySeconds(row.attempts));
    await this.db.pool.query(
      `UPDATE public.whatsapp_outbound
          SET status = 'pending', error_detail = left($2, 500),
              next_attempt_at = now() + make_interval(secs => $3::int)
        WHERE id = $1 AND status = 'sending'`,
      [row.id, res.error, wait],
    );
    return "retried";
  }

  /** ¿Ya se le mandaron al teléfono demasiados mensajes del bot en la última hora? */
  private async overHourlyCap(row: OutboundRow): Promise<boolean> {
    const { rows } = await this.db.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.whatsapp_outbound
        WHERE org_id = $1 AND phone = $2 AND author = 'bot' AND id <> $3
          AND status IN ('sent', 'sending') AND created_at > now() - interval '1 hour'`,
      [row.org_id, row.phone, row.id],
    );
    return (rows[0]?.n ?? 0) >= this.config.whatsapp.botOutboundPerHour;
  }

  private async finish(
    id: string,
    status: "sent" | "failed" | "expired" | "skipped",
    extra: { messageId?: string; error?: string; viaTemplate?: boolean },
  ): Promise<void> {
    await this.db.pool.query(
      `UPDATE public.whatsapp_outbound
          SET status = $2, wa_message_id = $3, error_detail = $4, via_template = $5,
              sent_at = CASE WHEN $2 = 'sent' THEN now() ELSE sent_at END
        WHERE id = $1 AND status = 'sending'`,
      [
        id,
        status,
        extra.messageId ?? null,
        extra.error?.slice(0, 500) ?? null,
        extra.viaTemplate ?? false,
      ],
    );
  }
}
