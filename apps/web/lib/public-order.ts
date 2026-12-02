import { PUBLIC_ORDER_MAX_QUANTITY } from "@erp-web-bridge/shared-types";

/** Ayudas puras de la página pública de pedidos (`/pedir/<slug>`, Fase 22.3). */

/** Productos por página: pocos, porque cada tarjeta lleva su formulario y en un teléfono hidratar 24 pesa. */
export const PUBLIC_PAGE_SIZE = 12;

/** El carrito de cada tienda va aparte en el navegador (`useCart` lo guarda con este «usuario»). */
export const publicCartScope = (slug: string) => `pedir.${slug}`;

export interface PublicParams {
  q: string;
  category: string;
  page: number;
  inStock: boolean;
}

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Filtros de la URL, tolerantes: lo raro cae a su valor por defecto en vez de dar error. */
export function parsePublicParams(raw: Raw): PublicParams {
  const page = Number(first(raw.page));
  return {
    q: first(raw.q).trim().slice(0, 80),
    category: first(raw.category).trim().slice(0, 100),
    page: Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1,
    inStock: ["1", "true"].includes(first(raw.in_stock)),
  };
}

/** Texto de consulta para la API con los filtros vigentes. */
export function catalogQuery(params: PublicParams, limit = PUBLIC_PAGE_SIZE): string {
  const query = new URLSearchParams();
  if (params.q) query.set("q", params.q);
  if (params.category) query.set("category", params.category);
  if (params.inStock) query.set("in_stock", "1");
  if (params.page > 1) query.set("page", String(params.page));
  query.set("limit", String(limit));
  return query.toString();
}

/** Enlace de la página con los filtros vigentes, cambiando solo lo indicado. */
export function pageHref(
  slug: string,
  params: PublicParams,
  change: Partial<PublicParams>,
): string {
  const next = { ...params, ...change };
  const query = new URLSearchParams();
  if (next.q) query.set("q", next.q);
  if (next.category) query.set("category", next.category);
  if (next.inStock) query.set("in_stock", "1");
  if (next.page > 1) query.set("page", String(next.page));
  const text = query.toString();
  return text ? `/pedir/${slug}?${text}` : `/pedir/${slug}`;
}

/** Cantidad de un campo de texto: entero de 1 al máximo de un pedido público; si no, `null`. */
export function parsePublicQuantity(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const quantity = Number(trimmed);
  return quantity >= 1 && quantity <= PUBLIC_ORDER_MAX_QUANTITY ? quantity : null;
}

/** Enlace de «¿Necesitas ayuda?» a WhatsApp de la tienda (wa.me, sin Meta). `null` si la tienda no puso teléfono. */
export function helpLink(phone: string | null, storeName: string): string | null {
  if (!phone || !/^\+[1-9][0-9]{7,14}$/.test(phone)) return null;
  const text = `Hola, necesito ayuda con mi pedido en ${storeName}.`;
  return `https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(text)}`;
}

export type PublicOrderFailureCode =
  "invalid" | "not_found" | "unavailable_products" | "rate_limited" | "unexpected";

export interface PublicOrderFailure {
  code: PublicOrderFailureCode;
  message: string;
  /** SKU que ya no se pueden pedir (para quitarlos del carrito). */
  skus?: string[];
  /** Segundos que faltan para poder reintentar (límite). */
  retryAfterSeconds?: number;
}

/** «45 minutos» / «2 horas» / «1 minuto»: para decir cuánto falta sin números de segundos. */
export function waitText(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes < 60) return minutes === 1 ? "1 minuto" : `${minutes} minutos`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? "1 hora" : `${hours} horas`;
}

/** Traduce la respuesta de `POST /v1/public/orgs/:slug/orders` a algo que la pantalla sabe mostrar. */
export function mapPublicOrderFailure(
  status: number,
  body: unknown,
  retryAfterHeader?: string | null,
): PublicOrderFailure {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  switch (status) {
    case 404:
      return { code: "not_found", message: "Esta tienda no está recibiendo pedidos por la web." };
    case 429: {
      const seconds = Number(retryAfterHeader);
      const retryAfterSeconds = Number.isFinite(seconds) && seconds > 0 ? seconds : undefined;
      return {
        code: "rate_limited",
        message: retryAfterSeconds
          ? `Se hicieron muchos pedidos con estos datos. Intenta de nuevo en ${waitText(retryAfterSeconds)} o escríbele a la tienda.`
          : "Se hicieron muchos pedidos con estos datos. Intenta más tarde o escríbele a la tienda.",
        retryAfterSeconds,
      };
    }
    case 400:
      return { code: "invalid", message: "Revisa los datos del pedido: algo no es válido." };
    case 411:
    case 413:
      return {
        code: "invalid",
        message: "El pedido es demasiado grande. Quita algunos productos.",
      };
    case 422:
      if (Array.isArray(b.skus)) {
        return {
          code: "unavailable_products",
          message: "Algunos productos ya no están disponibles. Los quitamos del pedido.",
          skus: b.skus.filter((s): s is string => typeof s === "string"),
        };
      }
      return { code: "invalid", message: "Revisa los datos del pedido: algo no es válido." };
    default:
      return {
        code: "unexpected",
        message: "No pudimos enviar el pedido. Inténtalo de nuevo: no se duplicará.",
      };
  }
}
