"use server";

import {
  publicOrderInputSchema,
  publicOrderResultSchema,
  publicQuoteInputSchema,
  publicQuoteSchema,
  type PublicOrderResult,
  type PublicQuote,
} from "@erp-web-bridge/shared-types";
import { apiUrl } from "../../../lib/api-url";
import { mapPublicOrderFailure, type PublicOrderFailure } from "../../../lib/public-order";
import { forwardHeaders } from "../../../lib/public-store";

const base = (slug: string) => `${apiUrl()}/v1/public/orgs/${encodeURIComponent(slug)}`;

export type PublicQuoteResult = { ok: true; quote: PublicQuote } | { ok: false; message: string };

/** Precios y total del carrito (solo SKU y cantidad viajan; los precios los fija la API). */
export async function quotePublicCart(
  slug: string,
  items: Array<{ sku: string; quantity: number }>,
): Promise<PublicQuoteResult> {
  const input = publicQuoteInputSchema.safeParse({ items });
  if (!input.success) return { ok: false, message: "El carrito no es válido." };
  try {
    const response = await fetch(`${base(slug)}/quote`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(await forwardHeaders()) },
      body: JSON.stringify(input.data),
      cache: "no-store",
    });
    if (response.status === 429) {
      return { ok: false, message: "Demasiadas consultas seguidas. Espera un momento." };
    }
    if (!response.ok)
      return { ok: false, message: "No se pudo calcular el pedido. Inténtalo de nuevo." };
    return { ok: true, quote: publicQuoteSchema.parse(await response.json()) };
  } catch {
    return { ok: false, message: "No se pudo calcular el pedido. Inténtalo de nuevo." };
  }
}

export interface PublicOrderForm {
  document: string;
  firstName: string;
  lastName: string;
  phone: string;
  note: string;
  /** Campo trampa: debe ir vacío. */
  website: string;
  idempotencyKey: string;
  items: Array<{ sku: string; quantity: number }>;
}

export type SubmitPublicOrderResult =
  | { ok: true; order: PublicOrderResult }
  | { ok: false; failure: PublicOrderFailure; fieldErrors?: Partial<Record<FieldName, string>> };

export type FieldName = "document" | "firstName" | "lastName" | "phone" | "note" | "items";

const FIELD_MESSAGES: Record<FieldName, string> = {
  document: "Escribe una cédula o RIF válido, por ejemplo V-12345678 o J-12345678-9.",
  firstName: "Escribe tu nombre (solo letras).",
  lastName: "Escribe tu apellido (solo letras).",
  phone: "Escribe un teléfono válido, por ejemplo 0412-1234567.",
  note: "La nota es demasiado larga (máximo 300 caracteres).",
  items: "Revisa los productos del pedido.",
};

/** Valida con el mismo contrato que la API (para marcar el campo que falla) y envía el pedido. */
export async function submitPublicOrder(
  slug: string,
  form: PublicOrderForm,
): Promise<SubmitPublicOrderResult> {
  const parsed = publicOrderInputSchema.safeParse({
    document: form.document,
    firstName: form.firstName,
    lastName: form.lastName,
    phone: form.phone,
    items: form.items,
    ...(form.note.trim() ? { note: form.note } : {}),
    idempotencyKey: form.idempotencyKey,
    ...(form.website ? { website: form.website } : {}),
  });
  if (!parsed.success) {
    const fieldErrors: Partial<Record<FieldName, string>> = {};
    for (const issue of parsed.error.issues) {
      const key = String(issue.path[0] ?? "") as FieldName;
      if (key in FIELD_MESSAGES) fieldErrors[key] ??= FIELD_MESSAGES[key];
    }
    return { ok: false, failure: mapPublicOrderFailure(400, null), fieldErrors };
  }

  let response: Response;
  try {
    response = await fetch(`${base(slug)}/orders`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(await forwardHeaders()) },
      // Se envía lo que vino del formulario (la API vuelve a normalizar); nunca precios ni totales.
      body: JSON.stringify({
        document: form.document,
        firstName: form.firstName,
        lastName: form.lastName,
        phone: form.phone,
        items: parsed.data.items,
        ...(parsed.data.note ? { note: parsed.data.note } : {}),
        idempotencyKey: parsed.data.idempotencyKey,
        ...(form.website ? { website: form.website } : {}),
      }),
      cache: "no-store",
    });
  } catch {
    return { ok: false, failure: mapPublicOrderFailure(0, null) };
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    return {
      ok: false,
      failure: mapPublicOrderFailure(response.status, body, response.headers.get("retry-after")),
    };
  }
  const result = publicOrderResultSchema.safeParse(body);
  if (!result.success) return { ok: false, failure: mapPublicOrderFailure(0, null) };
  return { ok: true, order: result.data };
}
