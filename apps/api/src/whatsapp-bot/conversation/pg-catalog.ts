import { Injectable, UnprocessableEntityException } from "@nestjs/common";
import { lineTotalUsd, shortOrderId, sumUsd } from "@erp-web-bridge/shared-types";
import { DatabaseService } from "../../database/database.module";
import { OrdersService } from "../../orders/orders.service";
import { PricingService } from "../../pricing/pricing.service";
import type { CatalogPort, OrderSummary, PlaceResult, ProductView, Quote, Who } from "./types";

/** Para buscar sin importar tildes ni mayúsculas («maiz» encuentra «Maíz»). */
export const FOLD = `translate(lower(%s), 'áéíóúüñàèìòù', 'aeiouunaeiou')`;

/** Escapa los comodines de LIKE de lo que escribe una persona. */
export function likePattern(word: string): string {
  return `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Palabras de la búsqueda (hasta 5, de 2 a 40 caracteres), sin tildes ni mayúsculas. */
export function searchWords(query: string): string[] {
  return query
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/\s+/u)
    .map((w) => w.replace(/[^\p{L}\p{N}.-]/gu, ""))
    .filter((w) => w.length >= 2 && w.length <= 40)
    .slice(0, 5);
}

/** Notas del pedido de un consumidor final: lo que el personal necesita ver en el ERP. */
export function consumerNotes(name: string, phone: string): string {
  return `WhatsApp · Consumidor final: ${name} · ${phone} · Paga en la tienda`;
}

/**
 * La ÚNICA implementación del catálogo del bot. Precios, totales y crédito salen de los mismos servicios que usa la
 * web (`PricingService`, `OrdersService`): el bot no calcula nada por su cuenta. El `org_id` sale siempre de `Who`,
 * que viene del número que recibió el mensaje y del vínculo teléfono → cliente, nunca de lo que escribe la persona.
 */
@Injectable()
export class PgCatalog implements CatalogPort {
  constructor(
    private readonly db: DatabaseService,
    private readonly pricing: PricingService,
    private readonly orders: OrdersService,
  ) {}

  private async priceListOf(who: Who): Promise<string | null> {
    const { rows } = await this.db.pool.query<{ price_list_id: string | null }>(
      `SELECT price_list_id FROM public.b2b_customers WHERE id = $1 AND org_id = $2`,
      [who.customerId, who.orgId],
    );
    return rows[0]?.price_list_id ?? null;
  }

  private async rateOf(orgId: string): Promise<number> {
    const { rows } = await this.db.pool.query<{ rate: string }>(
      `SELECT exchange_rate_bs::text AS rate FROM public.organizations WHERE id = $1`,
      [orgId],
    );
    return Number(rows[0]?.rate ?? 1);
  }

  async categories(who: Who): Promise<Array<{ name: string; count: number }>> {
    const { rows } = await this.db.pool.query<{ name: string; count: number }>(
      `SELECT category AS name, count(*)::int AS count
         FROM public.products
        WHERE org_id = $1 AND is_active AND category IS NOT NULL AND btrim(category) <> ''
        GROUP BY category
        ORDER BY category`,
      [who.orgId],
    );
    return rows;
  }

  async products(
    who: Who,
    filter: { category?: string; query?: string; offset: number; limit: number },
  ): Promise<{ items: ProductView[]; total: number; rateBs: number }> {
    const params: unknown[] = [who.orgId];
    let where = `p.org_id = $1 AND p.is_active`;
    if (filter.category !== undefined) {
      params.push(filter.category);
      where += ` AND p.category = $${params.length}`;
    }
    if (filter.query !== undefined) {
      const words = searchWords(filter.query);
      if (words.length === 0) return { items: [], total: 0, rateBs: await this.rateOf(who.orgId) };
      params.push(words.map(likePattern));
      where += ` AND ${FOLD.replace("%s", "p.name || ' ' || p.erp_sku")} LIKE ALL($${params.length}::text[])`;
    }
    params.push(filter.limit, filter.offset);
    const { rows } = await this.db.pool.query<{
      erp_sku: string;
      name: string;
      stock: string;
      total: string;
    }>(
      `SELECT p.erp_sku, p.name, p.stock::text AS stock, count(*) OVER ()::text AS total
         FROM public.products p
        WHERE ${where}
        ORDER BY p.name, p.erp_sku
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    const rateBs = await this.rateOf(who.orgId);
    if (rows.length === 0) {
      // Una página vacía pasado el final: el total real se pregunta aparte.
      const { rows: c } = await this.db.pool.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM public.products p WHERE ${where}`,
        params.slice(0, params.length - 2),
      );
      return { items: [], total: Number(c[0]?.n ?? 0), rateBs };
    }
    const priced = await this.pricing.priceLines(
      this.db.pool,
      who.orgId,
      await this.priceListOf(who),
      rows.map((r) => ({ sku: r.erp_sku, quantity: 1 })),
    );
    const items: ProductView[] = [];
    rows.forEach((r, i) => {
      const price = priced[i]?.price;
      if (!price) return;
      items.push({
        sku: r.erp_sku,
        name: r.name,
        unitPriceUsd: price.unitPriceUsd,
        stock: Number(r.stock),
      });
    });
    return { items, total: Number(rows[0]!.total), rateBs };
  }

  async product(who: Who, sku: string): Promise<{ product: ProductView; rateBs: number } | null> {
    const { rows } = await this.db.pool.query<{ erp_sku: string; name: string; stock: string }>(
      `SELECT erp_sku, name, stock::text AS stock
         FROM public.products WHERE org_id = $1 AND erp_sku = $2 AND is_active`,
      [who.orgId, sku],
    );
    const row = rows[0];
    if (!row) return null;
    const [line] = await this.pricing.priceLines(
      this.db.pool,
      who.orgId,
      await this.priceListOf(who),
      [{ sku, quantity: 1 }],
    );
    if (!line?.price) return null;
    return {
      product: {
        sku: row.erp_sku,
        name: row.name,
        unitPriceUsd: line.price.unitPriceUsd,
        stock: Number(row.stock),
      },
      rateBs: await this.rateOf(who.orgId),
    };
  }

  async quote(who: Who, lines: Array<{ sku: string; quantity: number }>): Promise<Quote> {
    const priced = await this.pricing.priceLines(
      this.db.pool,
      who.orgId,
      await this.priceListOf(who),
      lines,
    );
    const names = await this.db.pool.query<{ erp_sku: string; name: string }>(
      `SELECT erp_sku, name FROM public.products WHERE org_id = $1 AND erp_sku = ANY($2::text[])`,
      [who.orgId, lines.map((l) => l.sku)],
    );
    const nameOf = new Map(names.rows.map((r) => [r.erp_sku, r.name]));
    const out: Quote = {
      lines: [],
      totalUsd: 0,
      rateBs: await this.rateOf(who.orgId),
      unavailable: [],
    };
    for (const l of priced) {
      if (!l.available || !l.price) {
        out.unavailable.push(l.sku);
        continue;
      }
      out.lines.push({
        sku: l.sku,
        name: nameOf.get(l.sku) ?? l.sku,
        quantity: l.quantity,
        unitPriceUsd: l.price.unitPriceUsd,
        lineTotalUsd: lineTotalUsd(l.price.unitPriceUsd, l.quantity),
      });
    }
    out.totalUsd = sumUsd(out.lines.map((l) => l.lineTotalUsd));
    return out;
  }

  async place(
    who: Who,
    lines: Array<{ sku: string; quantity: number }>,
    idempotencyKey: string,
  ): Promise<PlaceResult> {
    const consumer = who.kind === "consumer";
    try {
      const order = await this.orders.place(
        who.orgId,
        who.customerId,
        {
          items: lines,
          notes: consumer ? consumerNotes(who.name, who.phone) : `WhatsApp · ${who.phone}`,
        },
        {
          sourceRef: idempotencyKey,
          channel: "whatsapp",
          // Consumidor final: reserva sin crédito que se paga en la tienda.
          skipCredit: consumer,
          payAtStore: consumer,
          contact: { name: who.name.slice(0, 100), phone: who.phone },
        },
      );
      return {
        ok: true,
        reference: shortOrderId(order.id),
        totalUsd: order.total_usd,
        rateBs: order.exchange_rate_used,
      };
    } catch (err) {
      if (err instanceof UnprocessableEntityException) {
        const body = err.getResponse() as Record<string, unknown>;
        if (body.code === "credit_limit_exceeded") {
          return {
            ok: false,
            code: "credit_limit_exceeded",
            availableUsd: Number(body.available_usd ?? 0),
            totalUsd: Number(body.order_total_usd ?? 0),
          };
        }
        if (Array.isArray(body.skus)) {
          return { ok: false, code: "unavailable", skus: body.skus.map(String) };
        }
      }
      throw err;
    }
  }

  async recentOrders(who: Who, limit: number): Promise<OrderSummary[]> {
    // Un consumidor final comparte el cliente genérico con todos los demás: sus pedidos se reconocen por su teléfono.
    const params: unknown[] = [who.orgId, who.customerId];
    let and = "";
    if (who.kind === "consumer") {
      params.push(who.phone);
      and = ` AND contact_phone = $${params.length}`;
    }
    params.push(limit);
    const { rows } = await this.db.pool.query<{
      id: string;
      status: string;
      total_usd: string;
      created_at: Date;
    }>(
      `SELECT id, status, total_usd::text AS total_usd, created_at FROM public.web_orders
        WHERE org_id = $1 AND customer_id = $2${and}
        ORDER BY created_at DESC LIMIT $${params.length}`,
      params,
    );
    return rows.map((r) => ({
      reference: shortOrderId(r.id),
      status: r.status,
      totalUsd: Number(r.total_usd),
      createdAt: r.created_at,
    }));
  }
}
