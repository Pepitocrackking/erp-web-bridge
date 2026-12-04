import { z } from "zod";
import { ORDER_MAX_QUANTITY } from "./contracts";

/**
 * Pedidos públicos (Fase 22): una persona sin cuenta arma un pedido y se identifica por su cédula o RIF.
 * Aquí viven las reglas puras (documento, teléfono) y los contratos de la API pública, compartidos por la API y la web.
 */

/** Máximo de líneas de un pedido público (el de un comprador B2B admite más: ver `ORDER_MAX_LINES`). */
export const PUBLIC_ORDER_MAX_LINES = 60;
/** Máximo de unidades por línea en un pedido público. */
export const PUBLIC_ORDER_MAX_QUANTITY = Math.min(ORDER_MAX_QUANTITY, 10_000);
/** Máximo de caracteres de la nota del cliente. */
export const PUBLIC_ORDER_NOTE_MAX = 300;

/**
 * Cédula o RIF comparable: letra del tipo (V, E, J, G, P o C) y entre 5 y 9 dígitos, todo junto y en mayúsculas.
 * Sin letra se toma como cédula venezolana (`V`). Devuelve `null` si no tiene forma de documento.
 *
 *   `V-12.345.678` → `V12345678`   `12345678` → `V12345678`   `j-30000001-1` → `J300000011`
 */
export function normalizeDocument(raw: string): string | null {
  const compact = raw.replace(/[\s.\-_/]/g, "").toUpperCase();
  const m = /^([VEJGPC]?)([0-9]{5,9})$/.exec(compact);
  if (!m) return null;
  return `${m[1] || "V"}${m[2]}`;
}

/** Cómo se muestra un documento sin revelarlo entero (`V12345678` → `V-••••5678`): para listas y registros. */
export function maskDocument(normalized: string): string {
  const type = normalized.slice(0, 1);
  const digits = normalized.slice(1);
  return `${type}-${"•".repeat(Math.max(digits.length - 4, 0))}${digits.slice(-4)}`;
}

/**
 * Teléfono a formato internacional (`+584121234567`). Acepta como lo escribe la gente en Venezuela:
 * `0412-1234567`, `0412 123 45 67`, `(0286) 9234567`, `584121234567`, `+58 412 1234567`, `4121234567`.
 * Un número con `+` de otro país se acepta si tiene entre 8 y 15 dígitos. `null` si no es un teléfono.
 */
export function normalizeLocalPhone(raw: string): string | null {
  const text = raw.trim();
  if (!/^\+?[0-9\s().-]{7,24}$/.test(text)) return null;
  const digits = text.replace(/\D/g, "");
  if (text.startsWith("+") && !digits.startsWith("58")) {
    return /^[1-9][0-9]{7,14}$/.test(digits) ? `+${digits}` : null;
  }
  let national = digits;
  if (national.startsWith("58") && national.length === 12) national = national.slice(2);
  else if (national.startsWith("0") && national.length === 11) national = national.slice(1);
  // Venezuela: 10 dígitos; el código de área (2xx fijos, 4xx móviles) nunca empieza por otro número.
  return /^[24][0-9]{9}$/.test(national) ? `+58${national}` : null;
}

/** Nombre o apellido: solo letras, espacios, apóstrofo, punto y guion; sin emojis ni invisibles. */
export function cleanPersonName(raw: string): string | null {
  const name = raw
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (name.length < 2 || name.length > 40) return null;
  return /^[\p{L}][\p{L}\p{M} .'’-]*$/u.test(name) ? name : null;
}

const documentSchema = z
  .string()
  .max(30)
  .transform((v, ctx) => {
    const n = normalizeDocument(v);
    if (n === null) {
      ctx.addIssue({ code: "custom", message: "Cédula o RIF inválido" });
      return z.NEVER;
    }
    return n;
  });

const localPhoneSchema = z
  .string()
  .max(30)
  .transform((v, ctx) => {
    const n = normalizeLocalPhone(v);
    if (n === null) {
      ctx.addIssue({ code: "custom", message: "Teléfono inválido" });
      return z.NEVER;
    }
    return n;
  });

const personNameSchema = z
  .string()
  .max(60)
  .transform((v, ctx) => {
    const n = cleanPersonName(v);
    if (n === null) {
      ctx.addIssue({ code: "custom", message: "Nombre inválido" });
      return z.NEVER;
    }
    return n;
  });

/**
 * Cuerpo de `POST /v1/public/orgs/:slug/orders`. Solo SKU y cantidad: precio, total, tasa, cliente y estado los fija el
 * servidor. El nombre y el teléfono se piden SIEMPRE, exista o no la cédula en el ERP: así la respuesta no delata si un
 * documento es de un cliente. `idempotencyKey` (un UUID que genera el navegador) hace seguro reintentar.
 */
export const publicOrderInputSchema = z.strictObject({
  document: documentSchema,
  firstName: personNameSchema,
  lastName: personNameSchema,
  phone: localPhoneSchema,
  items: z
    .array(
      z.strictObject({
        sku: z.string().trim().min(1).max(100),
        quantity: z.number().int().positive().max(PUBLIC_ORDER_MAX_QUANTITY),
      }),
    )
    .min(1)
    .max(PUBLIC_ORDER_MAX_LINES),
  note: z
    .string()
    .trim()
    .max(PUBLIC_ORDER_NOTE_MAX)
    // Sin caracteres de control (la nota termina en una columna de texto del ERP).
    .transform((v) =>
      v
        .replace(/[\p{Cc}\p{Cf}]/gu, " ")
        .replace(/\s+/g, " ")
        .trim(),
    )
    .optional(),
  idempotencyKey: z.uuid(),
  /**
   * Campo trampa: la página lo deja oculto y vacío. Un robot que rellena todo lo que ve lo llena; entonces la API
   * contesta como si hubiera recibido el pedido y no crea nada.
   */
  website: z.string().max(200).optional(),
});
export type PublicOrderInput = z.input<typeof publicOrderInputSchema>;
export type PublicOrderParsed = z.output<typeof publicOrderInputSchema>;

/** Consulta de `GET /v1/public/orgs/:slug/catalog`. */
export const publicCatalogQuerySchema = z.strictObject({
  q: z.string().trim().max(80).optional(),
  category: z.string().trim().max(100).optional(),
  in_stock: z
    .enum(["1", "true"])
    .transform(() => true)
    .optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(48).default(24),
});
export type PublicCatalogQuery = z.output<typeof publicCatalogQuerySchema>;

export const publicStoreSchema = z.object({
  name: z.string(),
  slug: z.string(),
  /** Bolívares por dólar de la tasa vigente. */
  rate_bs: z.number(),
  /** Teléfono de ayuda de la tienda por WhatsApp (formato internacional) o `null`. */
  help_phone: z.string().nullable(),
});

/**
 * Portada de la plataforma (Fase 25): las tiendas que aceptan pedidos sin cuenta. Solo lo que la propia tienda ya
 * muestra en su página pública: nombre, enlace y cuántos productos tiene. Nada de la organización por dentro.
 */
export const publicStoreListItemSchema = z.object({
  slug: z.string(),
  name: z.string(),
  product_count: z.number().int(),
});
export const publicStoreListSchema = z.object({
  stores: z.array(publicStoreListItemSchema),
});
export type PublicStoreListItem = z.infer<typeof publicStoreListItemSchema>;
export type PublicStoreList = z.infer<typeof publicStoreListSchema>;

export const publicProductSchema = z.object({
  sku: z.string(),
  name: z.string(),
  category: z.string().nullable(),
  price_usd: z.number(),
  price_bs: z.number(),
  stock: z.number(),
});

export const publicCatalogSchema = z.object({
  store: publicStoreSchema,
  categories: z.array(z.object({ name: z.string(), count: z.number().int() })),
  items: z.array(publicProductSchema),
  total: z.number().int(),
  page: z.number().int(),
  limit: z.number().int(),
});
export type PublicCatalog = z.infer<typeof publicCatalogSchema>;

/**
 * Lo que se devuelve al crear un pedido público: el número, las líneas y el total. NUNCA datos del cliente del ERP al
 * que quedó atado (ni su nombre, ni su código, ni su crédito): quien manda una cédula solo ve lo que él mismo pidió.
 */
export const publicOrderResultSchema = z.object({
  /** Número corto para decírselo a la tienda (los primeros caracteres del id). */
  reference: z.string(),
  status: z.literal("received"),
  items: z.array(
    z.object({
      sku: z.string(),
      name: z.string(),
      quantity: z.number().int(),
      unit_price_usd: z.number(),
      line_total_usd: z.number(),
    }),
  ),
  total_usd: z.number(),
  total_bs: z.number(),
  rate_bs: z.number(),
  pay_at_store: z.literal(true),
  /** Verdadero si es un reintento con la misma clave: no se creó otro pedido. */
  duplicate: z.boolean(),
});
export type PublicOrderResult = z.infer<typeof publicOrderResultSchema>;

/** Cuerpo de `POST /v1/public/orgs/:slug/quote`: el carrito del navegador (solo SKU y cantidad) para ver precios y total. */
export const publicQuoteInputSchema = z.strictObject({
  items: publicOrderInputSchema.shape.items,
});
export type PublicQuoteInput = z.infer<typeof publicQuoteInputSchema>;

export const publicQuoteSchema = z.object({
  /** Líneas disponibles, con el precio público vigente. */
  items: publicOrderResultSchema.shape.items,
  /** SKU que ya no existen o están inactivos: la página los quita del carrito. */
  unavailable: z.array(z.string()),
  total_usd: z.number(),
  total_bs: z.number(),
  rate_bs: z.number(),
});
export type PublicQuote = z.infer<typeof publicQuoteSchema>;

/**
 * Pedidos que toma el personal a nombre de un cliente (Fase 22.4). Solo SKU y cantidad: el precio es el de la lista del
 * cliente y lo fija el servidor. `idempotencyKey` hace seguro reintentar.
 */
export const STAFF_ORDER_MAX_LINES = 200;
export const staffOrderInputSchema = z.strictObject({
  customerId: z.uuid(),
  items: z
    .array(
      z.strictObject({
        sku: z.string().trim().min(1).max(100),
        quantity: z.number().int().positive().max(ORDER_MAX_QUANTITY),
      }),
    )
    .min(1)
    .max(STAFF_ORDER_MAX_LINES),
  note: z.string().trim().min(1).max(PUBLIC_ORDER_NOTE_MAX).optional(),
  idempotencyKey: z.uuid(),
});
export type StaffOrderInput = z.infer<typeof staffOrderInputSchema>;

export const staffQuoteInputSchema = z.strictObject({
  customerId: z.uuid(),
  items: staffOrderInputSchema.shape.items,
});
export type StaffQuoteInput = z.infer<typeof staffQuoteInputSchema>;

/** Búsqueda de clientes del panel: por cédula o RIF, razón social o código del ERP. */
export const staffCustomerSearchSchema = z.strictObject({
  q: z.string().trim().min(2).max(80),
});
export const staffCustomerSchema = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  tax_id: z.string(),
});
export const staffCustomerResultsSchema = z.object({ customers: z.array(staffCustomerSchema) });
export type StaffCustomer = z.infer<typeof staffCustomerSchema>;

/** Respuesta de crear un pedido a nombre de un cliente. */
export const staffOrderResultSchema = z.object({
  reference: z.string(),
  customer_name: z.string(),
  items: publicOrderResultSchema.shape.items,
  total_usd: z.number(),
  total_bs: z.number(),
  rate_bs: z.number(),
  duplicate: z.boolean(),
});
export type StaffOrderResult = z.infer<typeof staffOrderResultSchema>;
