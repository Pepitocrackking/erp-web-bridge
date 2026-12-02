import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  lineTotalUsd,
  shortOrderId,
  sumUsd,
  usdToBs,
  type PublicQuote,
  type StaffCustomer,
  type StaffOrderInput,
  type StaffOrderResult,
  type StaffQuoteInput,
} from "@erp-web-bridge/shared-types";
import { DatabaseService } from "../database/database.module";
import { PricingService } from "../pricing/pricing.service";
import { FOLD, likePattern, searchWords } from "../whatsapp-bot/conversation/pg-catalog";
import { OrdersService } from "./orders.service";

const STAFF_ROLES = ["owner", "admin", "staff"];

/**
 * Pedidos que el personal toma a nombre de un cliente (Fase 22.4): el respaldo del pedido público. El pedido va al
 * cliente elegido con SU lista de precios, sin validar crédito (la cajera cobra al retirarlo) y queda anotado con quién
 * lo tomó. Todo requiere ser personal de la organización (owner, admin o staff): un comprador no puede.
 */
@Injectable()
export class StaffOrdersService {
  constructor(
    private readonly db: DatabaseService,
    private readonly pricing: PricingService,
    private readonly orders: OrdersService,
  ) {}

  /** 404 si no es miembro (no se revela la organización); 403 si es comprador. */
  private async requireStaff(orgId: string, userId: string): Promise<void> {
    const member = await this.db.withUser(userId, async (client) => {
      const res = await client.query<{ role: string }>(
        "SELECT role FROM public.org_members WHERE org_id = $1 AND user_id = $2",
        [orgId, userId],
      );
      return res.rows[0];
    });
    if (!member) throw new NotFoundException("Organización no encontrada");
    if (!STAFF_ROLES.includes(member.role)) {
      throw new ForbiddenException("Solo el personal de la organización puede hacer esto");
    }
  }

  private async customer(
    orgId: string,
    customerId: string,
  ): Promise<{ name: string; priceListId: string | null; rate: number }> {
    const { rows } = await this.db.pool.query<{
      name: string;
      price_list_id: string | null;
      rate: string;
    }>(
      `SELECT c.business_name AS name, c.price_list_id, o.exchange_rate_bs::text AS rate
         FROM public.b2b_customers c JOIN public.organizations o ON o.id = c.org_id
        WHERE c.id = $1 AND c.org_id = $2 AND c.is_active`,
      [customerId, orgId],
    );
    if (!rows[0]) throw new NotFoundException("Cliente no encontrado");
    return { name: rows[0].name, priceListId: rows[0].price_list_id, rate: Number(rows[0].rate) };
  }

  /** Clientes activos por cédula o RIF (sin guiones ni puntos), razón social o código del ERP. Máximo 10. */
  async searchCustomers(orgId: string, userId: string, q: string): Promise<StaffCustomer[]> {
    await this.requireStaff(orgId, userId);
    const doc = q.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    const words = searchWords(q);
    const params: unknown[] = [
      orgId,
      doc.length >= 3 ? `%${doc.replace(/[\\%_]/g, "\\$&")}%` : null,
    ];
    let nameClause = "false";
    if (words.length > 0) {
      params.push(words.map(likePattern));
      nameClause = `${FOLD.replace("%s", "c.business_name")} LIKE ALL($${params.length}::text[])`;
    }
    params.push(q.trim().toUpperCase());
    const { rows } = await this.db.pool.query<StaffCustomer>(
      `SELECT c.id, c.erp_customer_code AS code, c.business_name AS name, c.tax_id
         FROM public.b2b_customers c
        WHERE c.org_id = $1 AND c.is_active
          AND ( ($2::text IS NOT NULL AND upper(regexp_replace(c.tax_id, '[^A-Za-z0-9]', '', 'g')) LIKE $2 ESCAPE '\\')
                OR ${nameClause}
                OR upper(c.erp_customer_code) = $${params.length} )
        ORDER BY c.business_name, c.id
        LIMIT 10`,
      params,
    );
    return rows;
  }

  /** Precios y total del pedido con la lista del cliente. No crea nada. */
  async quote(orgId: string, userId: string, input: StaffQuoteInput): Promise<PublicQuote> {
    await this.requireStaff(orgId, userId);
    const customer = await this.customer(orgId, input.customerId);
    const merged = new Map<string, number>();
    for (const l of input.items) merged.set(l.sku, (merged.get(l.sku) ?? 0) + l.quantity);
    const priced = await this.pricing.priceLines(
      this.db.pool,
      orgId,
      customer.priceListId,
      [...merged].map(([sku, quantity]) => ({ sku, quantity })),
    );
    const names = await this.db.pool.query<{ erp_sku: string; name: string }>(
      "SELECT erp_sku, name FROM public.products WHERE org_id = $1 AND erp_sku = ANY($2::text[])",
      [orgId, [...merged.keys()]],
    );
    const nameOf = new Map(names.rows.map((r) => [r.erp_sku, r.name]));
    const items: PublicQuote["items"] = [];
    const unavailable: string[] = [];
    for (const l of priced) {
      if (!l.available || !l.price) {
        unavailable.push(l.sku);
        continue;
      }
      items.push({
        sku: l.sku,
        name: nameOf.get(l.sku) ?? l.sku,
        quantity: l.quantity,
        unit_price_usd: l.price.unitPriceUsd,
        line_total_usd: lineTotalUsd(l.price.unitPriceUsd, l.quantity),
      });
    }
    const total = sumUsd(items.map((i) => i.line_total_usd));
    return {
      items,
      unavailable,
      total_usd: total,
      total_bs: usdToBs(total, customer.rate),
      rate_bs: customer.rate,
    };
  }

  /** Crea el pedido a nombre del cliente. Reintentar con la misma clave devuelve el mismo pedido. */
  async place(orgId: string, userId: string, input: StaffOrderInput): Promise<StaffOrderResult> {
    await this.requireStaff(orgId, userId);
    const customer = await this.customer(orgId, input.customerId);
    const sourceRef = `staff:${input.idempotencyKey}`;
    const existed =
      (
        await this.db.pool.query(
          "SELECT 1 FROM public.web_orders WHERE org_id = $1 AND source_ref = $2",
          [orgId, sourceRef],
        )
      ).rowCount === 1;
    if (existed) {
      // Una clave ya usada solo sirve para el MISMO cliente: así nadie lee el pedido de otro con su clave.
      const same = await this.db.pool.query(
        "SELECT 1 FROM public.web_orders WHERE org_id = $1 AND source_ref = $2 AND customer_id = $3 AND created_by = $4",
        [orgId, sourceRef, input.customerId, userId],
      );
      if (same.rowCount !== 1) {
        throw new UnprocessableEntityException("Esa clave de pedido ya se usó");
      }
    }
    const order = await this.orders.place(
      orgId,
      input.customerId,
      {
        items: input.items,
        notes: `Pedido tomado por el vendedor${input.note ? ` · ${input.note}` : ""}`.slice(0, 500),
      },
      { sourceRef, skipCredit: true, channel: "staff", createdBy: userId, payAtStore: true },
    );
    const names = await this.db.pool.query<{ erp_sku: string; name: string }>(
      "SELECT erp_sku, name FROM public.products WHERE org_id = $1 AND erp_sku = ANY($2::text[])",
      [orgId, order.items.map((i) => i.sku)],
    );
    const nameOf = new Map(names.rows.map((r) => [r.erp_sku, r.name]));
    return {
      reference: shortOrderId(order.id),
      customer_name: customer.name,
      items: order.items.map((i) => ({
        sku: i.sku,
        name: nameOf.get(i.sku) ?? i.sku,
        quantity: i.quantity,
        unit_price_usd: i.unit_price_usd,
        line_total_usd: lineTotalUsd(i.unit_price_usd, i.quantity),
      })),
      total_usd: order.total_usd,
      total_bs: usdToBs(order.total_usd, order.exchange_rate_used),
      rate_bs: order.exchange_rate_used,
      duplicate: existed,
    };
  }
}
