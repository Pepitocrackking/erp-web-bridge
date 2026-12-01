import { Injectable } from "@nestjs/common";
import { DatabaseService } from "../database/database.module";
import { cleanConsumerName } from "./contact-name";

/** Quién escribe, visto desde una tienda. */
export type Contact =
  /** Comprador B2B: pide con su lista de precios y su crédito, igual que en la web. */
  | {
      kind: "customer";
      customerId: string;
      customerCode: string;
      businessName: string;
      userId: string | null;
    }
  /** Consumidor final: pedidos al cliente genérico del ERP, SIN crédito, pagan en la tienda. */
  | { kind: "consumer"; consumerId: string; customerId: string; name: string }
  /** Nadie lo conoce. `canRegister`: la tienda deja darse de alta como consumidor final por el chat. */
  | { kind: "unknown"; canRegister: boolean }
  /** Conocido pero no puede pedir por el bot: hay que resolverlo con una persona de la tienda. */
  | { kind: "blocked"; reason: BlockedReason };

export type BlockedReason =
  /** El cliente (o el cliente genérico del consumidor) está inactivo en el ERP. */
  | "inactive_customer"
  /** El mismo teléfono está registrado en más de un cliente de la tienda: no se adivina cuál. */
  | "ambiguous_phone"
  /** Es consumidor final registrado, pero la tienda ya no vende a público general. */
  | "consumers_disabled";

export interface ResolvedContact {
  contact: Contact;
  store: { name: string; slug: string };
}

export type RegisterConsumerResult =
  | { ok: true; created: boolean; consumerId: string; customerId: string; name: string }
  | { ok: false; reason: "invalid_name" | "not_allowed" | "already_customer" };

interface SettingsRow {
  name: string;
  slug: string;
  allow_consumers: boolean | null;
  consumer_customer_id: string | null;
  consumer_customer_active: boolean | null;
}

/**
 * Vincula un teléfono de WhatsApp con un cliente de la tienda. Solo lee y escribe como la API (`postgres`): el
 * `org_id` sale siempre del número que recibió el mensaje, nunca de lo que escribe quien chatea.
 *
 * Un número registrado con consentimiento (`notification_recipients`) es un comprador B2B; uno que se dio de alta
 * por el chat es un consumidor final; cualquier otro es un desconocido y no se crea nada a su nombre (salvo el
 * alta explícita de consumidor final, si la tienda la permite).
 */
@Injectable()
export class ContactsService {
  constructor(private readonly db: DatabaseService) {}

  private async settingsOf(orgId: string): Promise<SettingsRow> {
    const { rows } = await this.db.pool.query<SettingsRow>(
      `SELECT o.name, o.slug, s.allow_consumers, s.consumer_customer_id,
              cc.is_active AS consumer_customer_active
         FROM public.organizations o
         LEFT JOIN public.whatsapp_settings s ON s.org_id = o.id
         LEFT JOIN public.b2b_customers cc ON cc.org_id = o.id AND cc.id = s.consumer_customer_id
        WHERE o.id = $1`,
      [orgId],
    );
    const row = rows[0];
    if (!row) throw new Error(`Organización inexistente: ${orgId}`);
    return row;
  }

  private canRegisterConsumers(s: SettingsRow): boolean {
    return (
      s.allow_consumers === true &&
      s.consumer_customer_id !== null &&
      s.consumer_customer_active === true
    );
  }

  /** Quién es `phone` (E.164) para la tienda `orgId`. */
  async resolve(orgId: string, phone: string): Promise<ResolvedContact> {
    const s = await this.settingsOf(orgId);
    const store = { name: s.name, slug: s.slug };

    // 1. Comprador B2B: teléfono con consentimiento vigente.
    const buyers = await this.db.pool.query<{
      customer_id: string;
      erp_customer_code: string;
      business_name: string;
      is_active: boolean;
      user_id: string | null;
    }>(
      `SELECT c.id AS customer_id, c.erp_customer_code, c.business_name, c.is_active, r.user_id
         FROM public.notification_recipients r
         JOIN public.b2b_customers c ON c.org_id = r.org_id AND c.id = r.customer_id
        WHERE r.org_id = $1 AND r.phone = $2 AND r.kind = 'customer'
          AND r.consent_at IS NOT NULL AND r.revoked_at IS NULL`,
      [orgId, phone],
    );
    const distinct = new Set(buyers.rows.map((b) => b.customer_id));
    if (distinct.size > 1)
      return { store, contact: { kind: "blocked", reason: "ambiguous_phone" } };
    const buyer = buyers.rows[0];
    if (buyer) {
      if (!buyer.is_active) {
        return { store, contact: { kind: "blocked", reason: "inactive_customer" } };
      }
      return {
        store,
        contact: {
          kind: "customer",
          customerId: buyer.customer_id,
          customerCode: buyer.erp_customer_code,
          businessName: buyer.business_name,
          userId: buyer.user_id,
        },
      };
    }

    // 2. Consumidor final dado de alta por el chat.
    const consumer = (
      await this.db.pool.query<{ id: string; display_name: string }>(
        `SELECT id, display_name FROM public.whatsapp_consumers WHERE org_id = $1 AND phone = $2`,
        [orgId, phone],
      )
    ).rows[0];
    if (consumer) {
      if (s.allow_consumers !== true) {
        return { store, contact: { kind: "blocked", reason: "consumers_disabled" } };
      }
      // Siempre el cliente genérico VIGENTE de la tienda: si lo cambió, los consumidores antiguos lo siguen.
      if (s.consumer_customer_id === null || s.consumer_customer_active !== true) {
        return { store, contact: { kind: "blocked", reason: "inactive_customer" } };
      }
      return {
        store,
        contact: {
          kind: "consumer",
          consumerId: consumer.id,
          customerId: s.consumer_customer_id,
          name: consumer.display_name,
        },
      };
    }

    // 3. Desconocido.
    return { store, contact: { kind: "unknown", canRegister: this.canRegisterConsumers(s) } };
  }

  /**
   * Da de alta a `phone` como consumidor final. Idempotente: si ya lo era, devuelve el mismo registro sin cambiar
   * su nombre (dos mensajes seguidos no crean dos personas). No se admite a un teléfono que ya es comprador B2B.
   */
  async registerConsumer(
    orgId: string,
    phone: string,
    rawName: string,
  ): Promise<RegisterConsumerResult> {
    const name = cleanConsumerName(rawName);
    if (name === null) return { ok: false, reason: "invalid_name" };

    const s = await this.settingsOf(orgId);
    if (!this.canRegisterConsumers(s)) return { ok: false, reason: "not_allowed" };

    const known = await this.resolve(orgId, phone);
    if (known.contact.kind === "customer" || known.contact.kind === "blocked") {
      return { ok: false, reason: "already_customer" };
    }

    const inserted = await this.db.pool.query<{ id: string }>(
      `INSERT INTO public.whatsapp_consumers (org_id, phone, display_name, customer_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (org_id, phone) DO NOTHING
       RETURNING id`,
      [orgId, phone, name, s.consumer_customer_id],
    );
    if (inserted.rows[0]) {
      return {
        ok: true,
        created: true,
        consumerId: inserted.rows[0].id,
        customerId: s.consumer_customer_id as string,
        name,
      };
    }
    const existing = (
      await this.db.pool.query<{ id: string; display_name: string }>(
        `SELECT id, display_name FROM public.whatsapp_consumers WHERE org_id = $1 AND phone = $2`,
        [orgId, phone],
      )
    ).rows[0]!;
    return {
      ok: true,
      created: false,
      consumerId: existing.id,
      customerId: s.consumer_customer_id as string,
      name: existing.display_name,
    };
  }
}
