import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config";
import { DatabaseService } from "../database/database.module";
import { ContactsService, type Contact } from "./contacts.service";
import { ConversationEngine } from "./conversation/engine";
import { toIncoming } from "./conversation/incoming";
import { loadConversation } from "./conversation/load-conversation";
import { text, type Out } from "./conversation/out";
import { PgCatalog } from "./conversation/pg-catalog";
import type { Conversation, EngineOutput, HandoffReason, Who } from "./conversation/types";
import { OutboundSender, type SendPassResult } from "./outbound-sender.service";
import {
  blockedReply,
  invalidNameReply,
  rateLimitReply,
  unknownReply,
  welcomeConsumerReply,
} from "./replies";
import { inboundVerdict } from "./send-policy";

/** Estado que solo vive en la base: se le pidió el nombre a un desconocido y se espera su respuesta. */
const REGISTER_STATE = "register";
const MAX_ATTEMPTS = 5;
/** Un mensaje reclamado y no cerrado en este tiempo se da por perdido y vuelve a la cola. */
const LEASE_SECONDS = 60;
const MAX_CONVERSATIONS_PER_TICK = 20;
const MAX_MESSAGES_PER_CONVERSATION = 10;
/** Cuánto espera el procesador entre pasadas cuando es la propia API (Docker, local) la que lo ejecuta. */
const LOOP_MS = 2000;

interface InboundRow {
  id: string;
  /** bigint de Postgres: llega como texto. */
  seq: string;
  phone_number_id: string;
  wa_message_id: string;
  msg_type: string;
  payload: unknown;
  received_at: Date;
  sent_at: Date | null;
}

interface Decision {
  conversation: Conversation;
  /** Estado a guardar si no es uno del motor (p. ej. «register»). */
  rawState?: string;
  out: Out[];
  handoff?: HandoffReason | "blocked";
}

export interface ProcessResult {
  /** Mensajes contestados (o descartados a propósito) en esta pasada. */
  processed: number;
  /** Mensajes que fallaron (se reintentan hasta {@link MAX_ATTEMPTS} veces). */
  failed: number;
}

/**
 * Toma los mensajes entrantes pendientes, en orden dentro de cada conversación, y los contesta.
 *
 * Cada mensaje se RECLAMA (`processing`), se decide qué contestar y se CIERRA en una transacción corta que guarda el
 * nuevo estado de la conversación, las respuestas (`whatsapp_outbound`, UNIQUE (inbound_id, seq)) y la marca de hecho.
 * Si algo falla antes de cerrar, no queda nada a medias y el mensaje se reintenta; si el tick se repite o se solapa, un
 * mensaje se contesta una sola vez (bloqueo asesor por conversación al reclamar, y cierre solo si el reclamo sigue
 * siendo nuestro). El único efecto fuera de esa transacción es crear el pedido, que es idempotente por el id del
 * mensaje que lo confirmó.
 */
@Injectable()
export class InboundProcessor implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(InboundProcessor.name);
  private readonly engine: ConversationEngine;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: DatabaseService,
    private readonly contacts: ContactsService,
    private readonly sender: OutboundSender,
    catalog: PgCatalog,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {
    this.engine = new ConversationEngine(catalog);
  }

  onModuleInit(): void {
    if (!this.config.whatsapp.schedulerEnabled) return;
    this.timer = setInterval(() => void this.kick(), LOOP_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Procesa ya lo pendiente, sin esperar al planificador (lo llama el webhook tras guardar un mensaje). Si la API es
   * una función sin servidor, puede congelarse al responder: el tick periódico es la red de seguridad.
   */
  kick(): Promise<void> {
    if (!this.config.whatsapp.botInline && !this.timer) return Promise.resolve();
    return this.guarded();
  }

  private async guarded(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.run();
      await this.sender.run();
    } catch (err) {
      this.log.error(`Procesador del bot: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.running = false;
    }
  }

  /** Una pasada completa del bot: contesta lo entrante y envía lo pendiente (lo que llama el tick). */
  async tick(): Promise<ProcessResult & { outbound: SendPassResult }> {
    const inbound = await this.run();
    return { ...inbound, outbound: await this.sender.run() };
  }

  /** `orgId` restringe la pasada a una organización (las pruebas; el tick las atiende todas). */
  async run(opts: { orgId?: string } = {}): Promise<ProcessResult> {
    const result: ProcessResult = { processed: 0, failed: 0 };
    const { rows: keys } = await this.db.pool.query<{ org_id: string; from_phone: string }>(
      `SELECT org_id, from_phone
         FROM public.whatsapp_inbound
        WHERE status = 'pending' AND ($2::uuid IS NULL OR org_id = $2)
        GROUP BY org_id, from_phone
        ORDER BY min(seq)
        LIMIT $1`,
      [MAX_CONVERSATIONS_PER_TICK, opts.orgId ?? null],
    );
    for (const key of keys) {
      for (let i = 0; i < MAX_MESSAGES_PER_CONVERSATION; i += 1) {
        const step = await this.processNext(key.org_id, key.from_phone);
        if (step === "done") result.processed += 1;
        else if (step === "failed") {
          result.failed += 1;
          break; // el siguiente mensaje de la misma persona espera a que este se reintente
        } else break; // «none» (no queda nada) o «locked» (lo atiende otra pasada)
      }
    }
    return result;
  }

  /**
   * Un paso: reclama el mensaje más antiguo de la conversación, decide qué contestar y lo cierra.
   *
   * Ninguna conexión se retiene mientras se decide (el motor consulta la base por el pool): cada fase es una
   * transacción corta. Un mensaje reclamado y no cerrado en {@link LEASE_SECONDS} s vuelve a estar pendiente.
   */
  private async processNext(
    orgId: string,
    phone: string,
  ): Promise<"done" | "none" | "locked" | "failed"> {
    const claimed = await this.claim(orgId, phone);
    if (claimed === "locked" || claimed === "none") return claimed;
    try {
      const decision = await this.decideFor(orgId, phone, claimed);
      const closed = await this.finish(orgId, phone, claimed, decision);
      return closed ? "done" : "locked"; // otro proceso cerró este mensaje primero
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.log.error(`Mensaje ${claimed.wa_message_id} de ${orgId}: ${detail}`);
      await this.recordFailure(claimed.id, detail);
      return "failed";
    }
  }

  /** Reclama el mensaje pendiente más antiguo de la conversación, si nadie más la está atendiendo. */
  private async claim(orgId: string, phone: string): Promise<InboundRow | "none" | "locked"> {
    const client = await this.db.pool.connect();
    try {
      await client.query("BEGIN");
      const lock = await client.query<{ ok: boolean }>(
        `SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS ok`,
        [`wa:${orgId}:${phone}`],
      );
      if (!lock.rows[0]?.ok) {
        await client.query("ROLLBACK");
        return "locked";
      }
      // Un reclamo viejo es de una ejecución que murió: vuelve a la cola.
      await client.query(
        `UPDATE public.whatsapp_inbound SET status = 'pending'
          WHERE org_id = $1 AND from_phone = $2 AND status = 'processing'
            AND claimed_at < now() - make_interval(secs => $3)`,
        [orgId, phone, LEASE_SECONDS],
      );
      const busy = await client.query(
        `SELECT 1 FROM public.whatsapp_inbound
          WHERE org_id = $1 AND from_phone = $2 AND status = 'processing' LIMIT 1`,
        [orgId, phone],
      );
      if (busy.rowCount) {
        await client.query("COMMIT");
        return "locked";
      }
      const row = (
        await client.query<InboundRow>(
          `UPDATE public.whatsapp_inbound SET status = 'processing', claimed_at = now()
            WHERE id = (
              SELECT id FROM public.whatsapp_inbound
               WHERE org_id = $1 AND from_phone = $2 AND status = 'pending'
               ORDER BY seq LIMIT 1 FOR UPDATE SKIP LOCKED)
            RETURNING id, seq, phone_number_id, wa_message_id, msg_type, payload, received_at, sent_at`,
          [orgId, phone],
        )
      ).rows[0];
      await client.query("COMMIT");
      return row ?? "none";
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async recordFailure(inboundId: string, detail: string): Promise<void> {
    await this.db.pool
      .query(
        `UPDATE public.whatsapp_inbound
            SET attempts = attempts + 1,
                error_detail = left($2, 500),
                status = CASE WHEN attempts + 1 >= $3 THEN 'failed' ELSE 'pending' END
          WHERE id = $1 AND status = 'processing'`,
        [inboundId, detail, MAX_ATTEMPTS],
      )
      .catch(() => undefined);
  }

  /** Lee la conversación y decide qué contestar. No escribe nada de la conversación. */
  private async decideFor(orgId: string, phone: string, msg: InboundRow): Promise<Decision | null> {
    await this.db.pool.query(
      `INSERT INTO public.whatsapp_conversations (org_id, phone) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [orgId, phone],
    );
    const row = (
      await this.db.pool.query<{ state: string; context: unknown; mode: string; misses: number }>(
        `SELECT state, context, mode, misses FROM public.whatsapp_conversations WHERE org_id = $1 AND phone = $2`,
        [orgId, phone],
      )
    ).rows[0]!;
    const incoming = toIncoming(msg.msg_type, msg.payload);
    if (incoming === null) return null; // reacciones y avisos del sistema: no se contestan

    // Anti-abuso por teléfono: pasado el límite, un solo aviso y después silencio. Se cuenta por orden de llegada
    // (no por la hora actual): reintentar este mismo mensaje da siempre el mismo veredicto.
    const w = this.config.whatsapp;
    const recent = (
      await this.db.pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM public.whatsapp_inbound
          WHERE org_id = $1 AND from_phone = $2 AND seq <= $3
            AND received_at > $4::timestamptz - make_interval(mins => $5)`,
        [orgId, phone, msg.seq, msg.received_at, w.botPhoneWindowMinutes],
      )
    ).rows[0]!.n;
    const verdict = inboundVerdict(recent, w.botPhoneLimit);
    if (verdict === "drop") return null;
    if (verdict === "warn") {
      const conversation = loadConversation(
        row.state === REGISTER_STATE ? { ...row, state: "menu" } : row,
      );
      return {
        conversation,
        rawState: row.state === REGISTER_STATE ? REGISTER_STATE : undefined,
        out: conversation.mode === "human" ? [] : [text(rateLimitReply())],
      };
    }
    return this.decide(orgId, phone, row, incoming, msg.wa_message_id);
  }

  /**
   * Cierra el mensaje: nuevo estado de la conversación, respuestas y marca de hecho, TODO en una transacción corta.
   * Devuelve falso si el reclamo ya no es nuestro (otro proceso lo cerró o venció): entonces no se escribe nada.
   */
  private async finish(
    orgId: string,
    phone: string,
    msg: InboundRow,
    decision: Decision | null,
  ): Promise<boolean> {
    const client = await this.db.pool.connect();
    try {
      await client.query("BEGIN");
      const closed = await client.query(
        `UPDATE public.whatsapp_inbound
            SET status = $2, processed_at = now(), attempts = attempts + 1
          WHERE id = $1 AND status = 'processing'`,
        [msg.id, decision === null ? "ignored" : "done"],
      );
      if (!closed.rowCount) {
        await client.query("ROLLBACK");
        return false;
      }
      if (decision !== null) {
        const conv = decision.conversation;
        await client.query(
          `UPDATE public.whatsapp_conversations
              SET state = $3, context = $4::jsonb, mode = $5, misses = $6,
                  handoff_reason = CASE WHEN $7::text IS NOT NULL THEN $7 ELSE handoff_reason END,
                  handoff_at = CASE WHEN $7::text IS NOT NULL THEN now() ELSE handoff_at END,
                  last_inbound_at = $8
            WHERE org_id = $1 AND phone = $2`,
          [
            orgId,
            phone,
            decision.rawState ?? conv.state,
            JSON.stringify(conv.context),
            conv.mode,
            conv.misses,
            decision.handoff ?? null,
            msg.sent_at ?? msg.received_at,
          ],
        );
        for (const [seq, out] of decision.out.entries()) {
          await client.query(
            `INSERT INTO public.whatsapp_outbound (org_id, phone, inbound_id, seq, kind, body, phone_number_id)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
             ON CONFLICT (inbound_id, seq) DO NOTHING`,
            [orgId, phone, msg.id, seq, out.kind, JSON.stringify(out), msg.phone_number_id],
          );
        }
      }
      await client.query("COMMIT");
      return true;
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /** Quién es la persona decide si conversa el motor o si recibe una respuesta fija. */
  private async decide(
    orgId: string,
    phone: string,
    row: { state: string; context: unknown; mode: string; misses: number },
    incoming: NonNullable<ReturnType<typeof toIncoming>>,
    messageId: string,
  ): Promise<Decision> {
    const { contact, store } = await this.contacts.resolve(orgId, phone);
    const registerUrl = this.config.publicWebUrl;
    const stored = loadConversation(row.state === REGISTER_STATE ? { ...row, state: "menu" } : row);

    const whoOf = (c: Contact): Who | null => {
      if (c.kind === "customer") {
        return {
          orgId,
          customerId: c.customerId,
          kind: "customer",
          name: c.businessName,
          phone,
          store,
        };
      }
      if (c.kind === "consumer") {
        return { orgId, customerId: c.customerId, kind: "consumer", name: c.name, phone, store };
      }
      return null;
    };

    const who = whoOf(contact);
    if (who) return this.engine.handle({ conversation: stored, incoming, who, messageId });

    // Cuando una persona de la tienda tiene la conversación, el bot calla también con quien aún no es cliente.
    if (stored.mode === "human") return { conversation: stored, out: [] };

    if (contact.kind === "blocked") {
      const out = [text(blockedReply({ store, reason: contact.reason, registerUrl }))];
      if (contact.reason === "ambiguous_phone") {
        return { conversation: { ...stored, mode: "human" }, out, handoff: "blocked" };
      }
      return { conversation: stored, out };
    }

    // Desconocido. Si la tienda lo permite y ya se le pidió el nombre, lo que escribe es su nombre.
    if (contact.kind === "unknown" && contact.canRegister) {
      if (row.state === REGISTER_STATE && incoming.type === "text") {
        const reg = await this.contacts.registerConsumer(orgId, phone, incoming.text);
        if (reg.ok) {
          const consumer: Who = {
            orgId,
            customerId: reg.customerId,
            kind: "consumer",
            name: reg.name,
            phone,
            store,
          };
          const first = await this.engine.handle({
            conversation: { state: "menu", context: { cart: [] }, mode: "bot", misses: 0 },
            incoming: { type: "text", text: "menu" },
            who: consumer,
            messageId,
          });
          return merge(first, [text(welcomeConsumerReply({ store, name: reg.name }))]);
        }
        if (reg.reason === "invalid_name") {
          return {
            conversation: stored,
            rawState: REGISTER_STATE,
            out: [text(invalidNameReply())],
          };
        }
      }
      return {
        conversation: stored,
        rawState: REGISTER_STATE,
        out: [text(unknownReply({ store, canRegister: true, registerUrl }))],
      };
    }

    return {
      conversation: stored,
      out: [text(unknownReply({ store, canRegister: false, registerUrl }))],
    };
  }
}

function merge(first: EngineOutput, before: Out[]): Decision {
  return {
    conversation: first.conversation,
    out: [...before, ...first.out],
    handoff: first.handoff,
  };
}
