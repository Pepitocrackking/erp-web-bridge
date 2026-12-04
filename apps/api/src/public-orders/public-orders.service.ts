import { randomBytes } from "node:crypto";
import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import {
  lineTotalUsd,
  shortOrderId,
  usdToBs,
  type PublicCatalog,
  type PublicCatalogQuery,
  type PublicOrderParsed,
  type PublicOrderResult,
  type PublicQuote,
  type PublicStoreList,
  sumUsd,
} from "@erp-web-bridge/shared-types";
import { DatabaseService } from "../database/database.module";
import { OrdersService } from "../orders/orders.service";
import { PricingService } from "../pricing/pricing.service";
import { PublicOrderLimiter } from "./public-order-limiter";
import { FOLD, likePattern, searchWords } from "../whatsapp-bot/conversation/pg-catalog";

/** Tope de tiendas en la portada: si algún día hay más, se pagina (hoy basta con esto). */
export const PUBLIC_STORES_LIMIT = 100;

/** Una tienda que acepta pedidos públicos, con lo que hace falta para atenderlos. */
interface PublicStore {
  orgId: string;
  name: string;
  slug: string;
  rateBs: number;
  /** Cliente genérico del ERP («consumidor final») y su lista de precios: la lista PÚBLICA de la tienda. */
  genericCustomerId: string;
  priceListId: string | null;
  helpPhone: string | null;
}

/** Notas del pedido que ve la cajera en el ERP: quién es, su cédula y su teléfono; paga en la tienda. */
export function publicOrderNotes(input: {
  firstName: string;
  lastName: string;
  document: string;
  phone: string;
  note?: string;
}): string {
  const head = `Pedido web · ${input.firstName} ${input.lastName} · ${input.document} · ${input.phone} · Paga en la tienda`;
  return input.note ? `${head} · Nota: ${input.note}`.slice(0, 500) : head;
}

/**
 * Catálogo y pedido SIN cuenta (Fase 22). Reglas que no se negocian:
 *  - La tienda decide (`public_order_settings.enabled`); apagada o inexistente es un 404 igual para las dos.
 *  - El precio es SIEMPRE el de la lista del cliente genérico, no el del cliente al que se ate el pedido.
 *  - Nunca se devuelve nada del cliente del ERP que coincida con la cédula (ni nombre, ni código, ni crédito).
 *  - El pedido llega al ERP como borrador; no hay crédito (`skipCredit`) y se paga en la tienda.
 */
@Injectable()
export class PublicOrdersService {
  private readonly log = new Logger(PublicOrdersService.name);

  constructor(
    private readonly db: DatabaseService,
    private readonly pricing: PricingService,
    private readonly orders: OrdersService,
    private readonly limiter: PublicOrderLimiter,
  ) {}

  private async storeOf(slug: string): Promise<PublicStore> {
    const { rows } = await this.db.pool.query<{
      id: string;
      name: string;
      slug: string;
      rate: string;
      customer_id: string;
      price_list_id: string | null;
      help_phone: string | null;
    }>(
      `SELECT o.id, o.name, o.slug, o.exchange_rate_bs::text AS rate, s.customer_id,
              c.price_list_id, s.help_phone
         FROM public.organizations o
         JOIN public.public_order_settings s ON s.org_id = o.id
         JOIN public.b2b_customers c ON c.org_id = o.id AND c.id = s.customer_id
        WHERE o.slug = $1 AND o.is_active AND s.enabled AND c.is_active`,
      [slug],
    );
    const r = rows[0];
    if (!r) throw new NotFoundException("Tienda no encontrada");
    return {
      orgId: r.id,
      name: r.name,
      slug: r.slug,
      rateBs: Number(r.rate),
      genericCustomerId: r.customer_id,
      priceListId: r.price_list_id,
      helpPhone: r.help_phone,
    };
  }

  /** Tiendas con pedidos públicos activos (las mismas que responden en `catalog`), por nombre. */
  async stores(): Promise<PublicStoreList> {
    const { rows } = await this.db.pool.query<{
      slug: string;
      name: string;
      product_count: number;
    }>(
      `SELECT o.slug, o.name,
              (SELECT count(*)::int FROM public.products p WHERE p.org_id = o.id AND p.is_active) AS product_count
         FROM public.organizations o
         JOIN public.public_order_settings s ON s.org_id = o.id
         JOIN public.b2b_customers c ON c.org_id = o.id AND c.id = s.customer_id
        WHERE o.is_active AND s.enabled AND c.is_active
        ORDER BY lower(o.name), o.slug
        LIMIT $1`,
      [PUBLIC_STORES_LIMIT],
    );
    return { stores: rows };
  }

  async catalog(slug: string, q: PublicCatalogQuery): Promise<PublicCatalog> {
    const store = await this.storeOf(slug);

    const params: unknown[] = [store.orgId];
    let where = "p.org_id = $1 AND p.is_active";
    if (q.category !== undefined && q.category !== "") {
      params.push(q.category);
      where += ` AND p.category = $${params.length}`;
    }
    if (q.in_stock) where += " AND p.stock > 0";
    if (q.q !== undefined && q.q !== "") {
      const words = searchWords(q.q);
      if (words.length === 0) return this.emptyCatalog(store, q);
      params.push(words.map(likePattern));
      where += ` AND ${FOLD.replace("%s", "p.name || ' ' || p.erp_sku")} LIKE ALL($${params.length}::text[])`;
    }
    const offset = (q.page - 1) * q.limit;
    const filterParams = [...params];
    params.push(q.limit, offset);

    const [rowsRes, categoriesRes] = await Promise.all([
      this.db.pool.query<{
        erp_sku: string;
        name: string;
        category: string | null;
        stock: string;
        total: string;
      }>(
        `SELECT p.erp_sku, p.name, p.category, p.stock::text AS stock, count(*) OVER ()::text AS total
           FROM public.products p
          WHERE ${where}
          ORDER BY p.name, p.erp_sku
          LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params,
      ),
      this.db.pool.query<{ name: string; count: number }>(
        `SELECT category AS name, count(*)::int AS count
           FROM public.products
          WHERE org_id = $1 AND is_active AND category IS NOT NULL AND btrim(category) <> ''
          GROUP BY category ORDER BY category`,
        [store.orgId],
      ),
    ]);
    const rows = rowsRes.rows;

    let total = rows.length > 0 ? Number(rows[0]!.total) : 0;
    if (rows.length === 0 && q.page > 1) {
      // Una página pasada del final: el total real se pregunta aparte.
      const c = await this.db.pool.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM public.products p WHERE ${where}`,
        filterParams,
      );
      total = Number(c.rows[0]?.n ?? 0);
    }

    const priced = await this.pricing.priceLines(
      this.db.pool,
      store.orgId,
      store.priceListId,
      rows.map((r) => ({ sku: r.erp_sku, quantity: 1 })),
    );
    const items: PublicCatalog["items"] = [];
    rows.forEach((r, i) => {
      const price = priced[i]?.price;
      if (!price) return;
      items.push({
        sku: r.erp_sku,
        name: r.name,
        category: r.category,
        price_usd: price.unitPriceUsd,
        price_bs: usdToBs(price.unitPriceUsd, store.rateBs),
        stock: Number(r.stock),
      });
    });
    return {
      store: this.storeView(store),
      categories: categoriesRes.rows,
      items,
      total,
      page: q.page,
      limit: q.limit,
    };
  }

  private async emptyCatalog(store: PublicStore, q: PublicCatalogQuery): Promise<PublicCatalog> {
    const { rows } = await this.db.pool.query<{ name: string; count: number }>(
      `SELECT category AS name, count(*)::int AS count
         FROM public.products
        WHERE org_id = $1 AND is_active AND category IS NOT NULL AND btrim(category) <> ''
        GROUP BY category ORDER BY category`,
      [store.orgId],
    );
    return {
      store: this.storeView(store),
      categories: rows,
      items: [],
      total: 0,
      page: q.page,
      limit: q.limit,
    };
  }

  private storeView(store: PublicStore): PublicCatalog["store"] {
    return {
      name: store.name,
      slug: store.slug,
      rate_bs: store.rateBs,
      help_phone: store.helpPhone,
    };
  }

  /** Precios y total del carrito del navegador con la lista pública. No crea nada ni gasta los límites de pedidos. */
  async quote(slug: string, lines: Array<{ sku: string; quantity: number }>): Promise<PublicQuote> {
    const store = await this.storeOf(slug);
    const repeated = new Set<string>();
    const merged = new Map<string, number>();
    for (const l of lines) {
      if (merged.has(l.sku)) repeated.add(l.sku);
      merged.set(l.sku, (merged.get(l.sku) ?? 0) + l.quantity);
    }
    const priced = await this.pricing.priceLines(
      this.db.pool,
      store.orgId,
      store.priceListId,
      [...merged].map(([sku, quantity]) => ({ sku, quantity })),
    );
    const names = await this.db.pool.query<{ erp_sku: string; name: string }>(
      "SELECT erp_sku, name FROM public.products WHERE org_id = $1 AND erp_sku = ANY($2::text[])",
      [store.orgId, [...merged.keys()]],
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
      total_bs: usdToBs(total, store.rateBs),
      rate_bs: store.rateBs,
    };
  }

  /**
   * A qué cliente del ERP va el pedido: el cliente ACTIVO de la tienda cuya cédula o RIF coincide (comparados sin
   * guiones, puntos ni espacios) o, si no hay ninguno o hay varios, el cliente genérico. Sin la letra, un cliente de
   * Saint guardado como «12345678» también coincide con «V12345678».
   */
  private async customerFor(store: PublicStore, document: string): Promise<string> {
    const candidates = [document];
    if (document.startsWith("V")) candidates.push(document.slice(1));
    const { rows } = await this.db.pool.query<{ id: string }>(
      `SELECT id FROM public.b2b_customers
        WHERE org_id = $1 AND is_active AND id <> $2
          AND upper(regexp_replace(tax_id, '[^A-Za-z0-9]', '', 'g')) = ANY($3::text[])
        LIMIT 2`,
      [store.orgId, store.genericCustomerId, candidates],
    );
    return rows.length === 1 ? rows[0]!.id : store.genericCustomerId;
  }

  async placeOrder(slug: string, input: PublicOrderParsed): Promise<PublicOrderResult> {
    const store = await this.storeOf(slug);

    // Campo trampa: un robot lo rellena. Se le contesta como si se hubiera recibido y no se crea nada.
    if (input.website !== undefined && input.website.trim() !== "") {
      this.log.warn(`campo trampa lleno en ${store.slug}: pedido descartado`);
      return {
        reference: randomBytes(4).toString("hex").toUpperCase(),
        status: "received",
        items: [],
        total_usd: 0,
        total_bs: 0,
        rate_bs: store.rateBs,
        pay_at_store: true,
        duplicate: false,
      };
    }

    const sourceRef = `pub:${input.idempotencyKey}`;

    const existed =
      (
        await this.db.pool.query(
          "SELECT 1 FROM public.web_orders WHERE org_id = $1 AND source_ref = $2",
          [store.orgId, sourceRef],
        )
      ).rowCount === 1;

    // Un reintento con la misma clave no cuenta: el primero ya gastó su golpe y el segundo no crea nada.
    if (!existed) await this.limiter.consume(store.orgId, input.document, input.phone);

    const customerId = await this.customerFor(store, input.document);
    const order = await this.orders.place(
      store.orgId,
      customerId,
      { items: input.items, notes: publicOrderNotes(input) },
      {
        sourceRef,
        skipCredit: true,
        channel: "web_public",
        payAtStore: true,
        priceListId: store.priceListId,
        contact: {
          name: `${input.firstName} ${input.lastName}`.slice(0, 100),
          phone: input.phone,
          document: input.document,
        },
      },
    );

    const names = await this.db.pool.query<{ erp_sku: string; name: string }>(
      "SELECT erp_sku, name FROM public.products WHERE org_id = $1 AND erp_sku = ANY($2::text[])",
      [store.orgId, order.items.map((i) => i.sku)],
    );
    const nameOf = new Map(names.rows.map((r) => [r.erp_sku, r.name]));

    if (!existed) {
      // Sin cédula ni teléfono en el registro: solo qué tienda, qué pedido y cuántas líneas.
      this.log.log(
        `pedido público ${shortOrderId(order.id)} de ${store.slug}: ${order.items.length} líneas`,
      );
    }
    return {
      reference: shortOrderId(order.id),
      status: "received",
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
      pay_at_store: true,
      duplicate: existed,
    };
  }
}
