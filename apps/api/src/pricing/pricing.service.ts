import { Injectable } from "@nestjs/common";
import { resolveUnitPrice, type PriceTier, type ResolvedPrice } from "@erp-web-bridge/shared-types";

/** Lo mínimo que necesita el servicio de una conexión (un `PoolClient` o un `Pool`). */
export interface Queryable {
  query<R extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: R[] }>;
}

export interface PricingRequestItem {
  sku: string;
  quantity: number;
}

export interface PricedLine {
  sku: string;
  quantity: number;
  /** Falso si el SKU no existe en la organización o está inactivo; entonces no hay precio. */
  available: boolean;
  /** Precio resuelto por el motor; `null` si el producto no está disponible. */
  price: ResolvedPrice | null;
}

interface ProductRow extends Record<string, unknown> {
  id: string;
  erp_sku: string;
  is_active: boolean;
  base_price: string;
  list_price: string | null;
}

interface TierRow extends Record<string, unknown> {
  product_id: string;
  min_quantity: string;
  price_usd: string;
}

/**
 * Carga de la base lo que el motor de precios (`shared-types`) necesita y lo aplica. La API es la
 * autoridad del precio: nada de lo que mande el cliente web decide un precio.
 *
 * Los precios llegan de Postgres como NUMERIC en texto y se convierten con `Number`: tienen como
 * mucho 2 decimales, así que la conversión es exacta; el redondeo y la suma los hace el motor y
 * `money.ts` en centavos.
 */
@Injectable()
export class PricingService {
  /**
   * Precia varias líneas de una organización para un cliente. `priceListId` es la lista del cliente
   * (`null` si no tiene: precio base y sin tramos). Devuelve las líneas en el mismo orden que `items`.
   */
  async priceLines(
    db: Queryable,
    orgId: string,
    priceListId: string | null,
    items: readonly PricingRequestItem[],
  ): Promise<PricedLine[]> {
    if (items.length === 0) return [];
    const skus = [...new Set(items.map((i) => i.sku))];

    const products = (
      await db.query<ProductRow>(
        `SELECT p.id, p.erp_sku, p.is_active, p.price_usd::text AS base_price,
                pp.price_usd::text AS list_price
           FROM public.products p
           LEFT JOIN public.product_prices pp
                  ON pp.org_id = p.org_id AND pp.product_id = p.id AND pp.price_list_id = $3::uuid
          WHERE p.org_id = $1 AND p.erp_sku = ANY($2::text[])`,
        [orgId, skus, priceListId],
      )
    ).rows;
    const bySku = new Map(products.map((p) => [p.erp_sku, p]));

    const tiersByProduct = new Map<string, PriceTier[]>();
    if (priceListId !== null && products.length > 0) {
      const tiers = (
        await db.query<TierRow>(
          `SELECT product_id, min_quantity::text AS min_quantity, price_usd::text AS price_usd
             FROM public.product_price_tiers
            WHERE org_id = $1 AND price_list_id = $2::uuid AND product_id = ANY($3::uuid[])`,
          [orgId, priceListId, products.map((p) => p.id)],
        )
      ).rows;
      for (const t of tiers) {
        const list = tiersByProduct.get(t.product_id) ?? [];
        list.push({ minQuantity: Number(t.min_quantity), priceUsd: Number(t.price_usd) });
        tiersByProduct.set(t.product_id, list);
      }
    }

    return items.map((item) => {
      const product = bySku.get(item.sku);
      if (!product || !product.is_active) {
        return { sku: item.sku, quantity: item.quantity, available: false, price: null };
      }
      const price = resolveUnitPrice(
        {
          basePriceUsd: Number(product.base_price),
          listPriceUsd: product.list_price === null ? null : Number(product.list_price),
          tiers: tiersByProduct.get(product.id) ?? [],
        },
        item.quantity,
      );
      return { sku: item.sku, quantity: item.quantity, available: true, price };
    });
  }
}
