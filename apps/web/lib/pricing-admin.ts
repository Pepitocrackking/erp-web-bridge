import type { SupabaseClient } from "@supabase/supabase-js";
import { searchFilter } from "./catalog";

/**
 * Gestión de listas de precio, precios por lista y tramos por volumen (panel, solo owner/admin).
 * Lee y escribe con el JWT de quien administra: RLS decide (solo owner/admin pueden escribir).
 */

export const PRICING_PAGE_SIZE = 20;
export const CUSTOMER_PAGE_SIZE = 50;
const USD_MAX = 1_000_000_000;
const QUANTITY_MAX = 1_000_000;

/** Importe en USD escrito por una persona: `8`, `8.5`, `8,50`. Sin miles; 0 a 2 decimales; no negativo. */
export function parseUsd(text: string): number | null {
  const t = text.trim();
  if (!/^\d{1,12}([.,]\d{1,2})?$/.test(t)) return null;
  const value = Number(t.replace(",", "."));
  return value <= USD_MAX ? value : null;
}

/** Cantidad mínima de un tramo: mayor que 0, hasta 2 decimales. */
export function parseQuantity(text: string): number | null {
  const value = parseUsd(text);
  return value !== null && value > 0 && value <= QUANTITY_MAX ? value : null;
}

export interface TierInput {
  minQuantity: number;
  priceUsd: number;
}

const cents = (n: number) => Math.round(n * 100);

/**
 * Un tramo tiene sentido si: no cuesta más que el precio de partida (lista o base) y, a más
 * cantidad, el precio nunca sube. Devuelve el motivo del rechazo o null si es válido. `existing`
 * no debe incluir un tramo con el mismo umbral (si lo hay, eso lo rechaza la base de datos).
 */
export function validateTier(
  existing: readonly TierInput[],
  candidate: TierInput,
  startingPriceUsd: number,
): string | null {
  if (cents(candidate.priceUsd) > cents(startingPriceUsd)) {
    return "El precio del tramo no puede ser mayor que el precio de la lista.";
  }
  for (const t of existing) {
    if (t.minQuantity < candidate.minQuantity && cents(t.priceUsd) < cents(candidate.priceUsd)) {
      return `Con más unidades el precio no puede subir: desde ${t.minQuantity} unidades ya cuesta menos.`;
    }
    if (t.minQuantity > candidate.minQuantity && cents(t.priceUsd) > cents(candidate.priceUsd)) {
      return `Con más unidades el precio no puede subir: el tramo desde ${t.minQuantity} unidades costaría más.`;
    }
  }
  return null;
}

const GENERIC_ERROR = "No se pudo guardar. Inténtalo de nuevo.";

/** Mensaje para el error de PostgREST/Postgres; lo desconocido no se muestra tal cual. */
export function pricingErrorMessage(error: { code?: string; message?: string } | null): string {
  switch (error?.code) {
    case "23505":
      return "Ya existe un registro igual (código de lista o cantidad mínima repetidos).";
    case "23503":
      return "No se puede borrar: la lista todavía tiene clientes asignados.";
    case "23514":
      return "Algún valor está fuera de rango.";
    case "42501":
      return "No tienes permiso para hacer esto.";
    default:
      return GENERIC_ERROR;
  }
}

export interface PriceListRow {
  id: string;
  code: string;
  name: string;
  isDefault: boolean;
  customers: number;
  pricedProducts: number;
}

export async function fetchPriceLists(
  supabase: SupabaseClient,
  orgId: string,
): Promise<PriceListRow[]> {
  const { data, error } = await supabase
    .from("price_lists")
    .select("id, code, name, is_default")
    .eq("org_id", orgId)
    .order("code", { ascending: true });
  if (error) throw new Error(`No se pudieron leer las listas: ${error.message}`);
  const lists = data ?? [];

  // Conteos: una consulta por lista y tabla (pocas listas por organización).
  const rows = await Promise.all(
    lists.map(async (l) => {
      const [customers, priced] = await Promise.all([
        supabase
          .from("b2b_customers")
          .select("id", { count: "exact", head: true })
          .eq("org_id", orgId)
          .eq("price_list_id", l.id),
        supabase
          .from("product_prices")
          .select("product_id", { count: "exact", head: true })
          .eq("org_id", orgId)
          .eq("price_list_id", l.id),
      ]);
      return {
        id: l.id as string,
        code: l.code as string,
        name: l.name as string,
        isDefault: l.is_default as boolean,
        customers: customers.count ?? 0,
        pricedProducts: priced.count ?? 0,
      };
    }),
  );
  return rows;
}

export interface CustomerAssignment {
  id: string;
  code: string;
  name: string;
  priceListId: string | null;
}

export async function fetchCustomerAssignments(
  supabase: SupabaseClient,
  orgId: string,
  q: string,
): Promise<CustomerAssignment[]> {
  let query = supabase
    .from("b2b_customers")
    .select("id, erp_customer_code, business_name, price_list_id")
    .eq("org_id", orgId)
    .eq("is_active", true);
  const filter = searchFilter(q);
  if (filter) {
    query = query.or(
      filter
        .replace("name.ilike", "business_name.ilike")
        .replace("erp_sku.ilike", "erp_customer_code.ilike"),
    );
  }
  const { data, error } = await query
    .order("business_name", { ascending: true })
    .limit(CUSTOMER_PAGE_SIZE);
  if (error) throw new Error(`No se pudieron leer los clientes: ${error.message}`);
  return (data ?? []).map((c) => ({
    id: c.id as string,
    code: c.erp_customer_code as string,
    name: c.business_name as string,
    priceListId: (c.price_list_id as string | null) ?? null,
  }));
}

export interface ProductPricingRow {
  id: string;
  sku: string;
  name: string;
  basePriceUsd: number;
  /** Precio del producto en la lista elegida; null si la lista no lo define (cobra el base). */
  listPriceUsd: number | null;
  tiers: { id: string; minQuantity: number; priceUsd: number }[];
}

export async function fetchProductPricing(
  supabase: SupabaseClient,
  orgId: string,
  listId: string,
  q: string,
): Promise<ProductPricingRow[]> {
  let query = supabase
    .from("products")
    .select("id, erp_sku, name, price_usd")
    .eq("org_id", orgId)
    .eq("is_active", true);
  const filter = searchFilter(q);
  if (filter) query = query.or(filter);
  const { data: products, error } = await query
    .order("erp_sku", { ascending: true })
    .limit(PRICING_PAGE_SIZE);
  if (error) throw new Error(`No se pudieron leer los productos: ${error.message}`);
  const ids = (products ?? []).map((p) => p.id as string);
  if (ids.length === 0) return [];

  const [prices, tiers] = await Promise.all([
    supabase
      .from("product_prices")
      .select("product_id, price_usd")
      .eq("org_id", orgId)
      .eq("price_list_id", listId)
      .in("product_id", ids),
    supabase
      .from("product_price_tiers")
      .select("id, product_id, min_quantity, price_usd")
      .eq("org_id", orgId)
      .eq("price_list_id", listId)
      .in("product_id", ids)
      .order("min_quantity", { ascending: true }),
  ]);
  if (prices.error) throw new Error(`No se pudieron leer los precios: ${prices.error.message}`);
  if (tiers.error) throw new Error(`No se pudieron leer los tramos: ${tiers.error.message}`);

  const priceOf = new Map(
    (prices.data ?? []).map((r) => [r.product_id as string, Number(r.price_usd)]),
  );
  return (products ?? []).map((p) => ({
    id: p.id as string,
    sku: p.erp_sku as string,
    name: p.name as string,
    basePriceUsd: Number(p.price_usd),
    listPriceUsd: priceOf.get(p.id as string) ?? null,
    tiers: (tiers.data ?? [])
      .filter((t) => t.product_id === p.id)
      .map((t) => ({
        id: t.id as string,
        minQuantity: Number(t.min_quantity),
        priceUsd: Number(t.price_usd),
      })),
  }));
}
