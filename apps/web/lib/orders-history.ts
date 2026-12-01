import { usdToBs } from "@erp-web-bridge/shared-types";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Membership } from "./catalog";

export const MY_ORDERS_PAGE_SIZE = 20;
/** Por encima de esto una «página» es un error o un abuso: se trata como la primera. */
const PAGE_MAX = 100_000;

export type OrderTone = "info" | "success" | "warning" | "error" | "neutral";

export interface OrderStatusView {
  label: string;
  /** Una frase que explica qué significa para el comprador. */
  hint: string;
  tone: OrderTone;
}

/**
 * Estado de un pedido tal como lo ve el COMPRADOR. Los nombres son distintos de los del panel del
 * personal (`orderStatusLabel`): aquí no se habla de «ERP» ni se muestran detalles técnicos. El
 * motivo exacto de un error es del personal, no del comprador.
 */
export function customerOrderStatus(status: string, orgName: string): OrderStatusView {
  switch (status) {
    case "pending_sync":
      return {
        label: "Recibido",
        hint: `Tu pedido llegó y se está enviando al sistema de ${orgName}.`,
        tone: "info",
      };
    case "synced_to_erp":
      return {
        label: "En revisión",
        hint: `${orgName} ya lo tiene como borrador y lo aprobará pronto.`,
        tone: "info",
      };
    case "approved":
      return { label: "Aprobado", hint: `${orgName} aprobó tu pedido.`, tone: "success" };
    case "rejected":
      return {
        label: "Rechazado",
        hint: `${orgName} no pudo aprobar este pedido. Comunícate con ellos.`,
        tone: "error",
      };
    case "cancelled":
      return { label: "Anulado", hint: "Este pedido fue anulado.", tone: "neutral" };
    case "error":
      return {
        label: "Con problemas",
        hint: `Hubo un problema al enviarlo. ${orgName} lo revisará desde su panel.`,
        tone: "warning",
      };
    default:
      return { label: status, hint: "", tone: "neutral" };
  }
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
/** Venezuela está en UTC−4 todo el año (sin horario de verano desde 2016). */
const CARACAS_OFFSET_MS = -4 * 60 * 60 * 1000;

/** `30 nov 2026, 14:05` en hora de Caracas, sin depender de los datos de idioma del entorno (ICU). */
export function formatOrderDate(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";
  const d = new Date(time + CARACAS_OFFSET_MS);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export interface OrderItemRow {
  sku: string;
  quantity: number;
  unit_price_usd: number;
}

export interface MyOrderRow {
  id: string;
  status: string;
  total_usd: number;
  exchange_rate_used: number;
  erp_order_reference: string | null;
  created_at: string;
  items: OrderItemRow[];
}

export interface MyOrder {
  id: string;
  /** Lo que el comprador reconoce: el número del ERP si ya lo tiene, y si no, los 8 primeros del id. */
  reference: string;
  status: OrderStatusView;
  createdAt: string;
  totalUsd: number;
  /** Bs con la tasa que regía cuando se hizo el pedido (no la de hoy). */
  totalBs: number;
  lines: { sku: string; name: string; quantity: number; unitUsd: number; lineUsd: number }[];
}

/** Lee `items` (JSON de la base) sin fiarse de su forma: lo que no encaja se descarta. */
export function parseOrderItems(value: unknown): OrderItemRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    if (typeof raw !== "object" || raw === null) return [];
    const { sku, quantity, unit_price_usd } = raw as Record<string, unknown>;
    if (typeof sku !== "string" || !sku) return [];
    const q = Number(quantity);
    const price = Number(unit_price_usd);
    if (!Number.isFinite(q) || q <= 0 || !Number.isFinite(price) || price < 0) return [];
    return [{ sku, quantity: q, unit_price_usd: price }];
  });
}

export function toMyOrder(
  row: MyOrderRow,
  orgName: string,
  names: ReadonlyMap<string, string>,
): MyOrder {
  const totalUsd = Number(row.total_usd);
  const rate = Number(row.exchange_rate_used);
  return {
    id: row.id,
    reference: row.erp_order_reference?.trim() || row.id.slice(0, 8),
    status: customerOrderStatus(row.status, orgName),
    createdAt: row.created_at,
    totalUsd,
    totalBs: rate > 0 ? usdToBs(totalUsd, rate) : 0,
    lines: parseOrderItems(row.items).map((item) => ({
      sku: item.sku,
      name: names.get(item.sku) ?? item.sku,
      quantity: item.quantity,
      unitUsd: item.unit_price_usd,
      lineUsd: Math.round(item.unit_price_usd * 100 * item.quantity) / 100,
    })),
  };
}

/** Número de página de la URL: entero de 1 en adelante; lo inválido vuelve a la primera. */
export function parseOrdersPage(raw: string | string[] | undefined): number {
  const text = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? "";
  const page = /^\d+$/.test(text) ? Number(text) : 1;
  return page >= 1 && page <= PAGE_MAX ? page : 1;
}

export interface MyOrdersPage {
  orders: MyOrder[];
  total: number;
  page: number;
  pageCount: number;
}

/**
 * Pedidos del comprador en su organización actual, del más nuevo al más viejo. Se filtra por su
 * cliente además de por organización; RLS ya limita a sus pedidos aunque el filtro faltara.
 */
export async function fetchMyOrders(
  supabase: SupabaseClient,
  membership: Membership,
  page: number,
): Promise<MyOrdersPage> {
  if (!membership.customerId) return { orders: [], total: 0, page: 1, pageCount: 1 };
  const from = (page - 1) * MY_ORDERS_PAGE_SIZE;
  const { data, count, error } = await supabase
    .from("web_orders")
    .select("id, status, total_usd, exchange_rate_used, erp_order_reference, created_at, items", {
      count: "exact",
    })
    .eq("org_id", membership.orgId)
    .eq("customer_id", membership.customerId)
    .order("created_at", { ascending: false })
    .range(from, from + MY_ORDERS_PAGE_SIZE - 1);
  if (error) throw new Error(`No se pudieron leer tus pedidos: ${error.message}`);

  const rows = (data ?? []) as unknown as MyOrderRow[];
  const skus = [...new Set(rows.flatMap((r) => parseOrderItems(r.items).map((i) => i.sku)))];
  const names = new Map<string, string>();
  if (skus.length > 0) {
    const { data: products, error: productsError } = await supabase
      .from("products")
      .select("erp_sku, name")
      .eq("org_id", membership.orgId)
      .in("erp_sku", skus);
    if (productsError) {
      throw new Error(`No se pudieron leer los productos: ${productsError.message}`);
    }
    for (const p of products ?? []) names.set(p.erp_sku, p.name);
  }

  const total = count ?? 0;
  return {
    orders: rows.map((row) => toMyOrder(row, membership.orgName, names)),
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / MY_ORDERS_PAGE_SIZE)),
  };
}
