import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type {
  ConversationList,
  ConversationModeResult,
  ConversationSummary,
  ConversationThread,
  StaffMessageResult,
  ThreadMessage,
} from "@erp-web-bridge/shared-types";
import { DatabaseService } from "../database/database.module";
import { OutboundSender } from "./outbound-sender.service";
import { decideDelivery } from "./send-policy";
import { describeInbound, describeOut, previewOf } from "./thread-text";

const LIST_LIMIT = 100;
const THREAD_LIMIT = 60;

interface ConversationRow {
  phone: string;
  mode: string;
  handoff_reason: string | null;
  handoff_at: Date | null;
  last_inbound_at: Date | null;
  updated_at: Date;
  customer_name: string | null;
  consumer_name: string | null;
  last_text: unknown;
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/**
 * Lo que el personal hace con las conversaciones del bot desde el panel: verlas, tomar el control (el bot calla),
 * escribir como persona y devolver el control al bot. Todo se comprueba contra la membresía del usuario: un
 * no miembro recibe 404 y un comprador 403.
 */
@Injectable()
export class ConversationsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly sender: OutboundSender,
  ) {}

  private async requireStaff(orgId: string, userId: string): Promise<void> {
    const member = await this.db.withUser(userId, async (client) => {
      const res = await client.query<{ role: string }>(
        "SELECT role FROM public.org_members WHERE org_id = $1 AND user_id = $2",
        [orgId, userId],
      );
      return res.rows[0];
    });
    if (!member) throw new NotFoundException("Organización no encontrada");
    if (member.role === "customer") {
      throw new ForbiddenException(
        "Solo el personal de la organización puede ver las conversaciones",
      );
    }
  }

  private summary(row: ConversationRow, now: Date): ConversationSummary {
    const name = row.customer_name ?? row.consumer_name ?? null;
    return {
      phone: row.phone,
      name,
      contactKind: row.customer_name ? "customer" : row.consumer_name ? "consumer" : "unknown",
      mode: row.mode === "human" ? "human" : "bot",
      handoffReason: (row.handoff_reason as ConversationSummary["handoffReason"]) ?? null,
      handoffAt: iso(row.handoff_at),
      lastInboundAt: iso(row.last_inbound_at),
      windowOpen:
        decideDelivery({
          author: "staff",
          createdAt: now,
          lastInboundAt: row.last_inbound_at,
          now,
        }).mode === "freeform",
      preview: row.last_text === null ? null : previewOf(String(row.last_text)),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  // El último mensaje de la conversación para la vista previa (entrante o saliente, el más reciente).
  private static readonly SELECT = `
    SELECT c.phone, c.mode, c.handoff_reason, c.handoff_at, c.last_inbound_at, c.updated_at,
           (SELECT b.business_name
              FROM public.notification_recipients r
              JOIN public.b2b_customers b ON b.org_id = r.org_id AND b.id = r.customer_id
             WHERE r.org_id = c.org_id AND r.phone = c.phone AND r.kind = 'customer'
               AND r.consent_at IS NOT NULL AND r.revoked_at IS NULL
             ORDER BY r.created_at LIMIT 1) AS customer_name,
           (SELECT k.display_name FROM public.whatsapp_consumers k
             WHERE k.org_id = c.org_id AND k.phone = c.phone) AS consumer_name,
           (SELECT m.t FROM (
              SELECT i.received_at AS at, i.msg_type || '|' || i.payload::text AS t
                FROM public.whatsapp_inbound i WHERE i.org_id = c.org_id AND i.from_phone = c.phone
              UNION ALL
              SELECT o.created_at, 'out|' || o.body::text
                FROM public.whatsapp_outbound o WHERE o.org_id = c.org_id AND o.phone = c.phone
            ) m ORDER BY m.at DESC LIMIT 1) AS last_raw
      FROM public.whatsapp_conversations c`;

  async list(orgId: string, userId: string): Promise<ConversationList> {
    await this.requireStaff(orgId, userId);
    const { rows } = await this.db.pool.query<ConversationRow & { last_raw: string | null }>(
      `${ConversationsService.SELECT}
        WHERE c.org_id = $1
        ORDER BY (c.mode = 'human') DESC, coalesce(c.last_inbound_at, c.updated_at) DESC
        LIMIT $2`,
      [orgId, LIST_LIMIT],
    );
    const now = new Date();
    return {
      items: rows.map((r) => this.summary({ ...r, last_text: textFromRaw(r.last_raw) }, now)),
    };
  }

  async thread(orgId: string, userId: string, digits: string): Promise<ConversationThread> {
    await this.requireStaff(orgId, userId);
    const phone = `+${digits}`;
    const { rows } = await this.db.pool.query<ConversationRow & { last_raw: string | null }>(
      `${ConversationsService.SELECT} WHERE c.org_id = $1 AND c.phone = $2`,
      [orgId, phone],
    );
    const row = rows[0];
    if (!row) throw new NotFoundException("Conversación no encontrada");

    const inbound = await this.db.pool.query<{
      id: string;
      at: Date;
      msg_type: string;
      payload: unknown;
    }>(
      `SELECT id, received_at AS at, msg_type, payload FROM public.whatsapp_inbound
        WHERE org_id = $1 AND from_phone = $2 ORDER BY seq DESC LIMIT $3`,
      [orgId, phone, THREAD_LIMIT],
    );
    const outbound = await this.db.pool.query<{
      id: string;
      at: Date;
      body: unknown;
      author: string;
      status: string;
      via_template: boolean;
      error_detail: string | null;
      delivery_status: "failed" | "delivered" | "read" | null;
      delivery_code: number | null;
      delivery_title: string | null;
    }>(
      `SELECT id::text, created_at AS at, body, author, status, via_template, error_detail,
              delivery_status, delivery_code, delivery_title
         FROM public.whatsapp_outbound
        WHERE org_id = $1 AND phone = $2 ORDER BY id DESC LIMIT $3`,
      [orgId, phone, THREAD_LIMIT],
    );
    const messages: ThreadMessage[] = [
      ...inbound.rows.map((m): ThreadMessage => ({
        id: `in:${m.id}`,
        direction: "in",
        author: "customer",
        at: m.at.toISOString(),
        text: describeInbound(m.msg_type, m.payload),
        status: null,
        delivery: null,
        deliveryError: null,
        viaTemplate: false,
        error: null,
      })),
      ...outbound.rows.map((m): ThreadMessage => ({
        id: `out:${m.id}`,
        direction: "out",
        author: m.author === "staff" ? "staff" : "bot",
        at: m.at.toISOString(),
        text: describeOut(m.body),
        status: m.status,
        delivery: m.status === "sent" ? (m.delivery_status ?? "sent") : null,
        deliveryError:
          m.status === "sent" && m.delivery_status === "failed"
            ? `${m.delivery_code ?? "?"}: ${m.delivery_title ?? "sin motivo"}`
            : null,
        viaTemplate: m.via_template,
        error: m.error_detail,
      })),
    ]
      .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
      .slice(-THREAD_LIMIT);
    return {
      conversation: this.summary({ ...row, last_text: textFromRaw(row.last_raw) }, new Date()),
      messages,
    };
  }

  /** El bot calla y la conversación pasa a una persona. Idempotente. */
  async take(orgId: string, userId: string, digits: string): Promise<ConversationModeResult> {
    await this.requireStaff(orgId, userId);
    const phone = `+${digits}`;
    const changed = await this.switchMode(
      orgId,
      phone,
      "human",
      `UPDATE public.whatsapp_conversations
          SET mode = 'human', taken_by = $3, handoff_at = coalesce(handoff_at, now())
        WHERE org_id = $1 AND phone = $2`,
      [userId],
    );
    return { phone, mode: "human", changed };
  }

  /** Devuelve la conversación al bot, que arranca de nuevo desde el menú (sin el pedido a medias). Idempotente. */
  async release(orgId: string, userId: string, digits: string): Promise<ConversationModeResult> {
    await this.requireStaff(orgId, userId);
    const phone = `+${digits}`;
    const changed = await this.switchMode(
      orgId,
      phone,
      "bot",
      `UPDATE public.whatsapp_conversations
          SET mode = 'bot', state = 'menu', context = '{"cart":[]}'::jsonb, misses = 0,
              handoff_reason = NULL, handoff_at = NULL, taken_by = NULL
        WHERE org_id = $1 AND phone = $2`,
      [],
    );
    return { phone, mode: "bot", changed };
  }

  /** Cambia el modo con la fila bloqueada: dos personas que lo piden a la vez ven un solo «changed». */
  private async switchMode(
    orgId: string,
    phone: string,
    target: "bot" | "human",
    updateSql: string,
    extra: unknown[],
  ): Promise<boolean> {
    const client = await this.db.pool.connect();
    try {
      await client.query("BEGIN");
      const cur = (
        await client.query<{ mode: string }>(
          `SELECT mode FROM public.whatsapp_conversations WHERE org_id = $1 AND phone = $2 FOR UPDATE`,
          [orgId, phone],
        )
      ).rows[0];
      if (!cur) throw new NotFoundException("Conversación no encontrada");
      const changed = cur.mode !== target;
      // Ya estaba en ese modo: no se toca nada (ni quién la tomó ni cuándo).
      if (changed) await client.query(updateSql, [orgId, phone, ...extra]);
      await client.query("COMMIT");
      return changed;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Escribe como persona de la tienda. Exige haber tomado el control (si no, el bot y la persona hablarían a la vez).
   * Con la ventana de 24 h cerrada solo sale la plantilla de reapertura: el texto NO se entrega y la respuesta lo
   * dice (`deliveredAs: "template"`).
   */
  async send(
    orgId: string,
    userId: string,
    digits: string,
    text: string,
  ): Promise<StaffMessageResult> {
    await this.requireStaff(orgId, userId);
    const phone = `+${digits}`;
    const conv = (
      await this.db.pool.query<{ mode: string; last_inbound_at: Date | null }>(
        `SELECT mode, last_inbound_at FROM public.whatsapp_conversations WHERE org_id = $1 AND phone = $2`,
        [orgId, phone],
      )
    ).rows[0];
    if (!conv) throw new NotFoundException("Conversación no encontrada");
    if (conv.mode !== "human") {
      throw new ConflictException({
        code: "not_in_human_mode",
        message: "Toma el control de la conversación antes de escribir",
      });
    }
    const now = new Date();
    const deliveredAs =
      decideDelivery({ author: "staff", createdAt: now, lastInboundAt: conv.last_inbound_at, now })
        .mode === "freeform"
        ? "text"
        : "template";
    const inserted = await this.db.pool.query<{ id: string }>(
      `INSERT INTO public.whatsapp_outbound (org_id, phone, kind, body, author, author_user_id, phone_number_id)
       VALUES ($1, $2, 'text', $3::jsonb, 'staff', $4,
               (SELECT i.phone_number_id FROM public.whatsapp_inbound i
                 WHERE i.org_id = $1 AND i.from_phone = $2 ORDER BY i.seq DESC LIMIT 1))
       RETURNING id::text`,
      [orgId, phone, JSON.stringify({ kind: "text", text }), userId],
    );
    // Sin esperar al planificador; si falla, el tick lo envía.
    await this.sender.run({ orgId }).catch(() => undefined);
    return { id: inserted.rows[0]!.id, deliveredAs };
  }
}

/** El texto de «tipo|JSON» que arma la consulta de la lista para la vista previa. */
function textFromRaw(raw: string | null): string | null {
  if (raw === null) return null;
  const sep = raw.indexOf("|");
  const type = raw.slice(0, sep);
  let body: unknown;
  try {
    body = JSON.parse(raw.slice(sep + 1));
  } catch {
    return null;
  }
  return type === "out" ? describeOut(body) : describeInbound(type, body);
}
