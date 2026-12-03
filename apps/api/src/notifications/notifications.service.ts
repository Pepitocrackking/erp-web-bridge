import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import {
  formatUsd,
  HANDOFF_REASON_TEXT,
  sanitizeTemplateParam,
  shortOrderId,
  templatesForEvent,
  type NotificationEvent,
  type NotificationTemplateSpec,
} from "@erp-web-bridge/shared-types";
import type { PoolClient } from "pg";
import { APP_CONFIG, type AppConfig } from "../config";
import { DatabaseService } from "../database/database.module";
import { NOTIFIER, type Notifier } from "./notifier";

interface EventRow {
  id: string; // BIGINT llega como texto
  org_id: string;
  type: NotificationEvent;
  ref: string;
  payload: Record<string, unknown>;
}

interface RecipientRow {
  id: string;
  kind: "staff" | "customer";
  phone: string;
  customer_id: string | null;
  user_id: string | null;
}

interface OutboxRow {
  id: string;
  org_id: string;
  phone: string;
  template_name: string;
  language: string;
  params: string[];
  attempts: number;
  recipient_active: boolean | null;
}

export interface TickResult {
  /** Eventos nuevos de «agente sin conexión» anotados por esta revisión. */
  offline: number;
  /** Eventos convertidos en mensajes. */
  events: number;
  /** Mensajes puestos en la cola. */
  queued: number;
  sent: number;
  /** Intentos que fallaron y se reintentarán (o quedaron fallidos). */
  failed: number;
  skipped: number;
  expired: number;
}

const EVENT_BATCH = 50;
const SEND_BATCH = 20;
/** Un envío que quedó «sending» más de esto es de una API que murió a medias: vuelve a la cola. */
const STUCK_SENDING_SECONDS = 300;

/** Espera antes del intento n+1: 30 s, 1 min, 2 min, 4 min... con tope de 1 h. */
export function backoffSeconds(attempts: number): number {
  return Math.min(3600, 30 * 2 ** Math.max(0, attempts - 1));
}

/**
 * Avisos por WhatsApp: convierte los hechos del negocio en mensajes y los envía.
 *
 *   eventos (triggers y la detección de agente sin conexión) → cola (un mensaje por destinatario con consentimiento)
 *   → proveedor (`Notifier`), con reintentos y caducidad.
 *
 * Todo el estado vive en la base, así que varias instancias de la API pueden correr a la vez sin duplicar: cada paso
 * reclama sus filas con `FOR UPDATE SKIP LOCKED`, y «una sola vez» lo garantizan las claves únicas de la base.
 */
@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(NotificationsService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(NOTIFIER) private readonly notifier: Notifier,
  ) {}

  onModuleInit(): void {
    const w = this.config.whatsapp;
    if (!w.schedulerEnabled) return;
    this.timer = setInterval(() => void this.tick(), w.checkIntervalSeconds * 1000);
    this.timer.unref();
    this.log.log(
      this.notifier.isConfigured()
        ? `Avisos por WhatsApp activos (revisión cada ${w.checkIntervalSeconds}s)`
        : "Avisos por WhatsApp: faltan WHATSAPP_PHONE_NUMBER_ID y WHATSAPP_ACCESS_TOKEN; los avisos esperan en la cola",
    );
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async tick(): Promise<void> {
    if (this.running) return; // una revisión lenta no se solapa con la siguiente
    this.running = true;
    try {
      await this.run();
    } catch (err) {
      this.log.error(`La revisión de avisos falló: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /**
   * Una pasada completa: detectar caídas, convertir eventos en mensajes y enviar lo pendiente. Sin argumentos mira TODAS las
   * organizaciones (lo que hace el planificador). Con `orgId` solo una: las pruebas de integración corren varios archivos a la
   * vez sobre la misma base y, sin este filtro, una pasada se llevaría los eventos de la prueba de al lado.
   */
  async run(opts: { orgId?: string } = {}): Promise<TickResult> {
    const orgId = opts.orgId ?? null;
    const offline = await this.detectOffline(orgId);
    const { events, queued } = await this.expandEvents(orgId);
    const sent = await this.sendDue(orgId);
    return { offline, events, queued, ...sent };
  }

  // ---- 1. Agente sin conexión ----------------------------------------------------------------------------------

  /**
   * Anota UN evento por caída (la memoria vive en `organizations.agent_offline_wa_notified_at`, así que un reinicio o
   * varias instancias no la repiten) y la rearma cuando el agente vuelve. Solo organizaciones con los avisos activos.
   */
  async detectOffline(orgId: string | null = null): Promise<number> {
    const windowSeconds = this.config.whatsapp.offlineAfterSeconds;
    const down = await this.db.pool.query<{
      id: string;
      name: string;
      offline_seconds: number;
      beat: string;
    }>(
      `WITH due AS (
         SELECT o.id FROM public.organizations o
          WHERE o.is_active
            AND o.last_heartbeat_at IS NOT NULL
            AND o.last_heartbeat_at < now() - make_interval(secs => $1::int)
            AND o.agent_offline_wa_notified_at IS NULL
            AND ($2::uuid IS NULL OR o.id = $2::uuid)
            AND EXISTS (SELECT 1 FROM public.notification_settings s WHERE s.org_id = o.id AND s.enabled)
            FOR UPDATE OF o SKIP LOCKED
       )
       UPDATE public.organizations o
          SET agent_offline_wa_notified_at = now()
         FROM due
        WHERE o.id = due.id
        RETURNING o.id, o.name, extract(epoch FROM now() - o.last_heartbeat_at)::int AS offline_seconds,
                  extract(epoch FROM o.last_heartbeat_at)::bigint::text AS beat`,
      [windowSeconds, orgId],
    );
    for (const o of down.rows) {
      await this.db.pool.query(
        `INSERT INTO public.notification_events (org_id, type, ref, payload)
         VALUES ($1, 'agent_offline', $2, $3)
         ON CONFLICT (org_id, type, ref) DO NOTHING`,
        [
          o.id,
          `${o.id}:${o.beat}`,
          JSON.stringify({ org_name: o.name, offline_seconds: o.offline_seconds }),
        ],
      );
    }
    // El agente volvió: se rearma para la próxima caída.
    await this.db.pool.query(
      `UPDATE public.organizations
          SET agent_offline_wa_notified_at = NULL
        WHERE agent_offline_wa_notified_at IS NOT NULL
          AND last_heartbeat_at > agent_offline_wa_notified_at
          AND last_heartbeat_at > now() - make_interval(secs => $1::int)
          AND ($2::uuid IS NULL OR id = $2::uuid)`,
      [windowSeconds, orgId],
    );
    return down.rows.length;
  }

  // ---- 2. Eventos → mensajes -----------------------------------------------------------------------------------

  async expandEvents(orgId: string | null = null): Promise<{ events: number; queued: number }> {
    let events = 0;
    let queued = 0;
    for (;;) {
      const batch = await this.db.withTransaction(async (client) => {
        const { rows } = await client.query<EventRow>(
          `SELECT id::text, org_id, type, ref, payload
             FROM public.notification_events
            WHERE processed_at IS NULL
              AND ($2::uuid IS NULL OR org_id = $2::uuid)
            ORDER BY id
            LIMIT $1
              FOR UPDATE SKIP LOCKED`,
          [EVENT_BATCH, orgId],
        );
        let q = 0;
        for (const ev of rows) {
          q += await this.queueEvent(client, ev);
          await client.query(
            `UPDATE public.notification_events SET processed_at = now() WHERE id = $1`,
            [ev.id],
          );
        }
        return { n: rows.length, q };
      });
      events += batch.n;
      queued += batch.q;
      if (batch.n < EVENT_BATCH) return { events, queued };
    }
  }

  /** Pone en la cola los mensajes de un evento. Devuelve cuántos puso. */
  private async queueEvent(client: PoolClient, ev: EventRow): Promise<number> {
    const enabled = await client.query<{ enabled: boolean }>(
      `SELECT enabled FROM public.notification_settings WHERE org_id = $1`,
      [ev.org_id],
    );
    if (!enabled.rows[0]?.enabled) return 0; // se apagaron entre el evento y su proceso
    const overrides = await client.query<{
      template_key: string;
      enabled: boolean;
      template_name: string;
      language: string;
    }>(
      `SELECT template_key, enabled, template_name, language FROM public.notification_templates WHERE org_id = $1`,
      [ev.org_id],
    );
    const byKey = new Map(overrides.rows.map((r) => [r.template_key, r]));
    const ctx = await this.loadContext(client, ev);
    let queued = 0;
    for (const spec of templatesForEvent(ev.type)) {
      const o = byKey.get(spec.key);
      if (o && !o.enabled) continue;
      const params = this.paramsFor(spec, ev, ctx);
      if (!params) continue;
      const recipients = await this.recipientsFor(client, spec, ev);
      for (const r of recipients) {
        const res = await client.query(
          `INSERT INTO public.notification_outbox
             (org_id, event_id, template_key, recipient_id, recipient_kind, phone, template_name, language, params, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + make_interval(hours => $10::int))
           ON CONFLICT (event_id, template_key, phone) DO NOTHING`,
          [
            ev.org_id,
            ev.id,
            spec.key,
            r.id,
            r.kind,
            r.phone,
            o?.template_name ?? spec.defaultName,
            o?.language ?? spec.defaultLanguage,
            JSON.stringify(params),
            this.config.whatsapp.expireHours,
          ],
        );
        queued += res.rowCount ?? 0;
      }
    }
    return queued;
  }

  private async loadContext(
    client: PoolClient,
    ev: EventRow,
  ): Promise<{ orgName: string; customerName: string }> {
    const org = await client.query<{ name: string }>(
      `SELECT name FROM public.organizations WHERE id = $1`,
      [ev.org_id],
    );
    const customerId = typeof ev.payload.customer_id === "string" ? ev.payload.customer_id : null;
    let customerName = "";
    if (ev.type === "conversation_handoff" && typeof ev.payload.phone === "string") {
      // Quién escribió: el cliente B2B con ese teléfono (consentimiento vigente) o el consumidor final registrado.
      const who = await client.query<{ name: string }>(
        `SELECT c.business_name AS name
           FROM public.notification_recipients r
           JOIN public.b2b_customers c ON c.org_id = r.org_id AND c.id = r.customer_id
          WHERE r.org_id = $1 AND r.kind = 'customer' AND r.phone = $2 AND r.revoked_at IS NULL
          UNION ALL
         SELECT w.display_name AS name FROM public.whatsapp_consumers w WHERE w.org_id = $1 AND w.phone = $2
          LIMIT 1`,
        [ev.org_id, ev.payload.phone],
      );
      return { orgName: org.rows[0]?.name ?? "", customerName: who.rows[0]?.name ?? "" };
    }
    if (customerId) {
      const c = await client.query<{ business_name: string }>(
        `SELECT business_name FROM public.b2b_customers WHERE org_id = $1 AND id = $2`,
        [ev.org_id, customerId],
      );
      customerName = c.rows[0]?.business_name ?? "";
    }
    return { orgName: org.rows[0]?.name ?? "", customerName };
  }

  /** Parámetros de la plantilla, en orden y saneados; null si el evento no trae lo necesario. */
  private paramsFor(
    spec: NotificationTemplateSpec,
    ev: EventRow,
    ctx: { orgName: string; customerName: string },
  ): string[] | null {
    const p = ev.payload;
    const order = typeof p.order_id === "string" ? shortOrderId(p.order_id) : "";
    const total =
      typeof p.total_usd === "number" || typeof p.total_usd === "string"
        ? formatUsd(Number(p.total_usd))
        : "";
    let raw: string[];
    switch (spec.key) {
      case "order_received_customer":
        raw = [order, total];
        break;
      case "order_received_staff":
        raw = [ctx.customerName, order, total];
        break;
      case "order_synced_customer":
        raw = [order, String(p.erp_order_reference ?? "")];
        break;
      case "order_rejected_customer":
        raw = [order];
        break;
      case "order_rejected_staff":
        raw = [ctx.customerName, order, String(p.reason ?? "")];
        break;
      case "access_approved_customer":
        raw = [String(p.org_name ?? ctx.orgName)];
        break;
      case "agent_offline_staff": {
        const secs = Number(p.offline_seconds);
        raw = [
          String(p.org_name ?? ctx.orgName),
          String(Number.isFinite(secs) ? Math.max(1, Math.round(secs / 60)) : ""),
        ];
        break;
      }
      case "conversation_handoff_staff":
        raw = [
          ctx.customerName || String(p.phone ?? ""),
          HANDOFF_REASON_TEXT[String(p.reason)] ?? "necesita atención",
        ];
        break;
      default:
        return null;
    }
    if (spec.params.length !== raw.length) {
      this.log.error(
        `La plantilla ${spec.key} espera ${spec.params.length} parámetros y el evento ${ev.id} dio ${raw.length}`,
      );
      return null;
    }
    return raw.map(sanitizeTemplateParam);
  }

  /** Destinatarios activos de una plantilla: sin consentimiento vigente no hay fila, y sin fila no hay mensaje. */
  private async recipientsFor(
    client: PoolClient,
    spec: NotificationTemplateSpec,
    ev: EventRow,
  ): Promise<RecipientRow[]> {
    if (spec.audience === "staff") {
      const r = await client.query<RecipientRow>(
        `SELECT id, kind, phone, customer_id, user_id FROM public.notification_recipients
          WHERE org_id = $1 AND kind = 'staff' AND revoked_at IS NULL`,
        [ev.org_id],
      );
      return r.rows;
    }
    const customerId = typeof ev.payload.customer_id === "string" ? ev.payload.customer_id : null;
    if (!customerId) return [];
    // «Acceso aprobado» va solo a quien pidió el acceso; los avisos de pedidos, a los compradores de ese cliente.
    const userId =
      ev.type === "access_approved" && typeof ev.payload.user_id === "string"
        ? ev.payload.user_id
        : null;
    const r = await client.query<RecipientRow>(
      `SELECT id, kind, phone, customer_id, user_id FROM public.notification_recipients
        WHERE org_id = $1 AND kind = 'customer' AND customer_id = $2 AND revoked_at IS NULL
          AND ($3::uuid IS NULL OR user_id = $3::uuid)`,
      [ev.org_id, customerId, userId],
    );
    return r.rows;
  }

  // ---- 3. Cola → proveedor -------------------------------------------------------------------------------------

  async sendDue(
    orgId: string | null = null,
  ): Promise<Pick<TickResult, "sent" | "failed" | "skipped" | "expired">> {
    const out = { sent: 0, failed: 0, skipped: 0, expired: 0 };
    // Los que ya no valen la pena (caducados) y los que quedaron «sending» de una API que murió.
    const exp = await this.db.pool.query(
      `UPDATE public.notification_outbox
          SET status = 'expired', last_error = coalesce(last_error, 'Caducó sin poder enviarse')
        WHERE status = 'pending' AND expires_at <= now()
          AND ($1::uuid IS NULL OR org_id = $1::uuid)`,
      [orgId],
    );
    out.expired = exp.rowCount ?? 0;
    await this.db.pool.query(
      `UPDATE public.notification_outbox SET status = 'pending'
        WHERE status = 'sending' AND updated_at < now() - make_interval(secs => $1::int)
          AND ($2::uuid IS NULL OR org_id = $2::uuid)`,
      [STUCK_SENDING_SECONDS, orgId],
    );
    // Sin credenciales no se reclama nada: los avisos esperan (y caducan si tarda demasiado).
    if (!this.notifier.isConfigured()) return out;

    for (;;) {
      const claimed = await this.db.pool.query<OutboxRow>(
        `WITH due AS (
           SELECT id FROM public.notification_outbox
            WHERE status = 'pending' AND next_attempt_at <= now() AND expires_at > now()
              AND ($2::uuid IS NULL OR org_id = $2::uuid)
            ORDER BY next_attempt_at
            LIMIT $1
              FOR UPDATE SKIP LOCKED
         )
         UPDATE public.notification_outbox ob
            SET status = 'sending', attempts = ob.attempts + 1
           FROM due
          WHERE ob.id = due.id
          RETURNING ob.id, ob.org_id, ob.phone, ob.template_name, ob.language, ob.params, ob.attempts,
                    (SELECT r.revoked_at IS NULL FROM public.notification_recipients r
                      WHERE r.org_id = ob.org_id AND r.id = ob.recipient_id) AS recipient_active`,
        [SEND_BATCH, orgId],
      );
      for (const row of claimed.rows) {
        const r = await this.deliver(row);
        out[r]++;
      }
      if (claimed.rows.length < SEND_BATCH) return out;
    }
  }

  private async deliver(row: OutboxRow): Promise<"sent" | "failed" | "skipped"> {
    // El consentimiento se vuelve a mirar al enviar: si lo retiró (o borraron al destinatario) mientras esperaba, no sale.
    if (row.recipient_active !== true) {
      await this.finish(row.id, "skipped", {
        error:
          row.recipient_active === null
            ? "El destinatario ya no existe"
            : "El destinatario retiró su consentimiento",
      });
      return "skipped";
    }
    const res = await this.notifier.send({
      to: row.phone,
      template: row.template_name,
      language: row.language,
      params: row.params,
    });
    if (res.ok) {
      await this.finish(row.id, "sent", { messageId: res.providerMessageId });
      return "sent";
    }
    const exhausted = row.attempts >= this.config.whatsapp.maxAttempts;
    if (res.permanent || exhausted) {
      this.log.warn(
        `Aviso ${row.id} fallido${res.permanent ? "" : " (intentos agotados)"}: ${res.error}`,
      );
      await this.finish(row.id, "failed", { error: res.error });
    } else {
      const wait = Math.max(res.retryAfterSeconds ?? 0, backoffSeconds(row.attempts));
      await this.db.pool.query(
        `UPDATE public.notification_outbox
            SET status = 'pending', last_error = $2, next_attempt_at = now() + make_interval(secs => $3::int)
          WHERE id = $1`,
        [row.id, res.error.slice(0, 1000), wait],
      );
    }
    return "failed";
  }

  private async finish(
    id: string,
    status: "sent" | "failed" | "skipped",
    extra: { messageId?: string; error?: string },
  ): Promise<void> {
    await this.db.pool.query(
      `UPDATE public.notification_outbox
          SET status = $2, provider_message_id = $3, last_error = $4,
              sent_at = CASE WHEN $2 = 'sent' THEN now() ELSE sent_at END
        WHERE id = $1`,
      [id, status, extra.messageId ?? null, extra.error?.slice(0, 1000) ?? null],
    );
  }

  /** Para el estado del panel: ¿hay proveedor configurado y a qué host apunta? Sin secretos. */
  providerStatus(): { channel: string; configured: boolean; host: string } {
    return {
      channel: this.notifier.channel,
      configured: this.notifier.isConfigured(),
      host: new URL(this.config.whatsapp.baseUrl).host,
    };
  }
}
