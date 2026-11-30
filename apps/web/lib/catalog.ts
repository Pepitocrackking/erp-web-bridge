import {
  resolveUnitPrice,
  usdToBs,
  type ProductPricing,
  type ResolvedPrice,
} from "@erp-web-bridge/shared-types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ORG_COOKIE, isOrgId, pickMembership } from "./org-selection";

export const CATALOG_PAGE_SIZE = 24;
const SEARCH_MAX_LENGTH = 80;
/** Por encima de esto una "página" es un error o un abuso: se trata como la primera. */
const PAGE_MAX = 100_000;
/** A partir de cuántas unidades se avisa "Quedan N". */
const LOW_STOCK_THRESHOLD = 10;
/** Tope de organizaciones que se leen para un usuario (más de esto es un error o un abuso). */
const MAX_MEMBERSHIPS = 50;

export type OrgRole = "owner" | "admin" | "staff" | "customer";

export interface CatalogParams {
  q: string;
  category: string;
  page: number;
}

type RawParam = string | string[] | undefined;

function first(value: RawParam): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

/** Normaliza los `searchParams` de la URL: nunca lanza, lo inválido vuelve al valor por defecto. */
export function parseCatalogParams(raw: {
  q?: RawParam;
  category?: RawParam;
  page?: RawParam;
}): CatalogParams {
  const clean = (v: RawParam) => first(v).replace(/\s+/g, " ").trim();
  const pageText = first(raw.page).trim();
  const page = /^\d+$/.test(pageText) ? Number(pageText) : 1;
  return {
    q: clean(raw.q).slice(0, SEARCH_MAX_LENGTH).trim(),
    category: clean(raw.category),
    page: page >= 1 && page <= PAGE_MAX ? page : 1,
  };
}

/**
 * Filtro `or` de PostgREST para buscar por nombre o SKU. El texto del usuario se mezcla en una
 * sintaxis con caracteres especiales (`,` separa condiciones, `()` agrupa, `"` y `\` escapan) y
 * `%`/`_` son comodines de LIKE, así que se eliminan en vez de intentar escaparlos.
 */
export function searchFilter(q: string): string | null {
  const term = q
    .replace(/[,()"\\%_*:]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!term) return null;
  return `name.ilike.*${term}*,erp_sku.ilike.*${term}*`;
}

/**
 * Precio unitario de un producto para un rol y una cantidad, con el motor de precios compartido
 * con la API. El comprador paga el precio de su lista y el tramo por volumen que le toque (RLS solo
 * le deja leer los de su lista); el personal ve el precio base, sin tramos.
 */
export function resolveRowPrice(role: OrgRole, row: ProductRow, quantity = 1): ResolvedPrice {
  return resolveUnitPrice(rowPricing(role, row), quantity);
}

/** Datos de precio de un producto para un rol: lo que `resolveUnitPrice` necesita (serializable). */
export function rowPricing(role: OrgRole, row: ProductRow): ProductPricing {
  const isCustomer = role === "customer";
  const listPrices = row.product_prices ?? [];
  return {
    basePriceUsd: Number(row.price_usd),
    listPriceUsd: isCustomer && listPrices.length > 0 ? Number(listPrices[0]!.price_usd) : null,
    tiers: isCustomer
      ? (row.product_price_tiers ?? []).map((t) => ({
          minQuantity: Number(t.min_quantity),
          priceUsd: Number(t.price_usd),
        }))
      : [],
  };
}

/** El comprador paga el precio de su lista (si la tiene); el personal ve el precio base. */
export function unitPriceUsd(
  role: OrgRole,
  basePriceUsd: number,
  listPrices: { price_usd: number }[],
): number {
  if (role === "customer" && listPrices.length > 0) return Number(listPrices[0]!.price_usd);
  return Number(basePriceUsd);
}

export interface StockLabel {
  text: string;
  level: "ok" | "low" | "out";
}

export function stockLabel(stock: number): StockLabel {
  if (stock <= 0) return { text: "Agotado", level: "out" };
  if (stock <= LOW_STOCK_THRESHOLD) {
    return { text: `Quedan ${String(stock).replace(".", ",")}`, level: "low" };
  }
  return { text: "Disponible", level: "ok" };
}

export interface ProductRow {
  id: string;
  erp_sku: string;
  name: string;
  description: string | null;
  category: string | null;
  image_urls: string[];
  price_usd: number;
  stock: number;
  product_prices: { price_usd: number }[];
  /** Tramos por volumen de la lista del comprador (vacío para el personal o si no hay). */
  product_price_tiers?: { min_quantity: number; price_usd: number }[];
}

export interface CatalogItem {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  category: string | null;
  imageUrl: string | null;
  priceUsd: number;
  priceBs: number;
  /** Tramos por volumen (de menor a mayor umbral), para mostrar «desde N unidades». */
  tiers: { minQuantity: number; priceUsd: number; priceBs: number }[];
  /** Datos para recotizar en el navegador al cambiar la cantidad (misma regla que la API). */
  pricing: ProductPricing;
  /** Tasa Bs/USD con la que se calcularon los Bs de esta tarjeta. */
  rateBs: number;
  stock: StockLabel;
}

export function toCatalogItem(row: ProductRow, role: OrgRole, rateBs: number): CatalogItem {
  const priceUsd = resolveRowPrice(role, row).unitPriceUsd;
  const tiers =
    role === "customer"
      ? (row.product_price_tiers ?? [])
          .map((t) => ({ minQuantity: Number(t.min_quantity), priceUsd: Number(t.price_usd) }))
          .sort((x, y) => x.minQuantity - y.minQuantity)
          .map((t) => ({ ...t, priceBs: usdToBs(t.priceUsd, rateBs) }))
      : [];
  return {
    id: row.id,
    sku: row.erp_sku,
    name: row.name,
    description: row.description,
    category: row.category,
    imageUrl: row.image_urls?.[0] ?? null,
    priceUsd,
    priceBs: usdToBs(priceUsd, rateBs),
    tiers,
    pricing: rowPricing(role, row),
    rateBs,
    stock: stockLabel(Number(row.stock)),
  };
}

export interface Membership {
  orgId: string;
  orgName: string;
  role: OrgRole;
  /** Cliente del ERP al que está atado el comprador (null en el personal). */
  customerId: string | null;
  rateBs: number;
}

/**
 * Todas las organizaciones a las que pertenece el usuario, de la más antigua a la más nueva. RLS
 * solo deja ver membresías propias a quien no es administrador, y los administradores ven las de
 * toda su organización: por eso se filtra por `user_id`.
 */
export async function fetchMemberships(
  supabase: SupabaseClient,
  userId: string,
): Promise<Membership[]> {
  const { data: members, error } = await supabase
    .from("org_members")
    .select("org_id, role, customer_id")
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(MAX_MEMBERSHIPS);
  if (error) throw new Error(`No se pudo leer la membresía: ${error.message}`);
  if (!members || members.length === 0) return [];

  const { data: orgs, error: orgError } = await supabase
    .from("organizations")
    .select("id, name, exchange_rate_bs")
    .in(
      "id",
      members.map((m) => m.org_id),
    );
  if (orgError) throw new Error(`No se pudo leer la organización: ${orgError.message}`);
  const byId = new Map((orgs ?? []).map((o) => [o.id, o]));
  return members.flatMap((m) => {
    const org = byId.get(m.org_id);
    if (!org) return [];
    return [
      {
        orgId: org.id,
        orgName: org.name,
        role: m.role as OrgRole,
        customerId: m.customer_id,
        rateBs: Number(org.exchange_rate_bs),
      },
    ];
  });
}

/** La organización elegida en el selector (cookie), solo si el usuario sigue siendo miembro. */
async function preferredOrgId(): Promise<string | null> {
  try {
    const { cookies } = await import("next/headers");
    const value = (await cookies()).get(ORG_COOKIE)?.value ?? null;
    return value && isOrgId(value) ? value : null;
  } catch {
    return null; // fuera de una petición (pruebas, scripts): sin preferencia
  }
}

export interface MembershipChoice {
  /** La organización con la que se trabaja ahora (null si no pertenece a ninguna). */
  current: Membership | null;
  /** Todas, para el selector (solo se muestra si hay más de una). */
  all: Membership[];
}

/** La organización actual del usuario y las demás a las que puede cambiar. */
export async function fetchMembershipChoice(
  supabase: SupabaseClient,
  userId: string,
): Promise<MembershipChoice> {
  const all = await fetchMemberships(supabase, userId);
  return { current: pickMembership(all, await preferredOrgId()), all };
}

/** La organización actual del usuario (la elegida en el selector o, si no, la más antigua). */
export async function fetchMembership(
  supabase: SupabaseClient,
  userId: string,
): Promise<Membership | null> {
  return (await fetchMembershipChoice(supabase, userId)).current;
}

export interface CategoryCount {
  category: string;
  count: number;
}

export async function fetchCategories(
  supabase: SupabaseClient,
  orgId: string,
): Promise<CategoryCount[]> {
  const { data, error } = await supabase
    .from("catalog_categories")
    .select("category, product_count")
    .eq("org_id", orgId)
    .order("category", { ascending: true });
  if (error) throw new Error(`No se pudieron leer las categorías: ${error.message}`);
  return (data ?? []).map((r) => ({ category: r.category, count: r.product_count }));
}

export interface CatalogPage {
  items: CatalogItem[];
  total: number;
  page: number;
  pageCount: number;
}

export async function fetchCatalog(
  supabase: SupabaseClient,
  membership: Membership,
  params: CatalogParams,
): Promise<CatalogPage> {
  const from = (params.page - 1) * CATALOG_PAGE_SIZE;
  let query = supabase
    .from("products")
    .select(
      "id, erp_sku, name, description, category, image_urls, price_usd, stock, product_prices(price_usd), product_price_tiers(min_quantity, price_usd)",
      { count: "exact" },
    )
    .eq("org_id", membership.orgId)
    .eq("is_active", true);
  if (params.category) query = query.eq("category", params.category);
  const filter = searchFilter(params.q);
  if (filter) query = query.or(filter);

  const { data, count, error } = await query
    .order("name", { ascending: true })
    .order("erp_sku", { ascending: true })
    .range(from, from + CATALOG_PAGE_SIZE - 1);
  if (error) throw new Error(`No se pudo leer el catálogo: ${error.message}`);

  const total = count ?? 0;
  return {
    items: ((data ?? []) as unknown as ProductRow[]).map((row) =>
      toCatalogItem(row, membership.role, membership.rateBs),
    ),
    total,
    page: params.page,
    pageCount: Math.max(1, Math.ceil(total / CATALOG_PAGE_SIZE)),
  };
}
