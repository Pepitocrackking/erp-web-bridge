"use server";

import {
  publicQuoteSchema,
  staffCustomerResultsSchema,
  staffOrderInputSchema,
  staffOrderResultSchema,
  staffQuoteInputSchema,
  type PublicQuote,
  type StaffCustomer,
  type StaffOrderResult,
} from "@erp-web-bridge/shared-types";
import { apiUrl } from "../../../lib/api-url";
import { fetchMembershipChoice } from "../../../lib/catalog";
import { createClient } from "../../../lib/supabase/server";

/** Personal de la organización con sesión: lo que hace falta para llamar a la API a nombre de un cliente. */
async function staffContext() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { current: membership } = await fetchMembershipChoice(supabase, user.id);
  if (!membership || membership.role === "customer") return null;
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) return null;
  return { supabase, orgId: membership.orgId, token: session.access_token };
}

const NOT_ALLOWED = "Tu sesión terminó o no tienes permiso. Entra de nuevo.";

async function call(path: string, token: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${apiUrl()}${path}`, {
    ...init,
    headers: {
      ...init.headers,
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    cache: "no-store",
  });
}

export type Result<T> = { ok: true; value: T } | { ok: false; message: string };

export async function searchStaffCustomers(q: string): Promise<Result<StaffCustomer[]>> {
  const ctx = await staffContext();
  if (!ctx) return { ok: false, message: NOT_ALLOWED };
  if (q.trim().length < 2) return { ok: true, value: [] };
  try {
    const res = await call(
      `/v1/orgs/${ctx.orgId}/staff-orders/customers?q=${encodeURIComponent(q.trim().slice(0, 80))}`,
      ctx.token,
    );
    if (!res.ok) return { ok: false, message: "No se pudo buscar. Inténtalo de nuevo." };
    return { ok: true, value: staffCustomerResultsSchema.parse(await res.json()).customers };
  } catch {
    return { ok: false, message: "No se pudo buscar. Inténtalo de nuevo." };
  }
}

export interface StaffProduct {
  sku: string;
  name: string;
  stock: number;
}

/** Productos activos por nombre o código (RLS: el personal ve los de su organización). Máximo 8. */
export async function searchStaffProducts(q: string): Promise<Result<StaffProduct[]>> {
  const ctx = await staffContext();
  if (!ctx) return { ok: false, message: NOT_ALLOWED };
  // Fuera lo que tiene significado en el filtro de PostgREST y en LIKE.
  const clean = q
    .replace(/[,()*%\\_"']/g, " ")
    .trim()
    .slice(0, 60);
  if (clean.length < 2) return { ok: true, value: [] };
  const { data, error } = await ctx.supabase
    .from("products")
    .select("erp_sku, name, stock")
    .eq("org_id", ctx.orgId)
    .eq("is_active", true)
    .or(`name.ilike.%${clean}%,erp_sku.ilike.%${clean}%`)
    .order("name")
    .limit(8);
  if (error) return { ok: false, message: "No se pudo buscar. Inténtalo de nuevo." };
  return {
    ok: true,
    value: (data ?? []).map((p) => ({ sku: p.erp_sku, name: p.name, stock: Number(p.stock) })),
  };
}

export async function quoteStaffOrder(
  customerId: string,
  items: Array<{ sku: string; quantity: number }>,
): Promise<Result<PublicQuote>> {
  const ctx = await staffContext();
  if (!ctx) return { ok: false, message: NOT_ALLOWED };
  const body = staffQuoteInputSchema.safeParse({ customerId, items });
  if (!body.success) return { ok: false, message: "El pedido no es válido." };
  try {
    const res = await call(`/v1/orgs/${ctx.orgId}/staff-orders/quote`, ctx.token, {
      method: "POST",
      body: JSON.stringify(body.data),
    });
    if (!res.ok)
      return { ok: false, message: "No se pudo calcular el pedido. Inténtalo de nuevo." };
    return { ok: true, value: publicQuoteSchema.parse(await res.json()) };
  } catch {
    return { ok: false, message: "No se pudo calcular el pedido. Inténtalo de nuevo." };
  }
}

export async function placeStaffOrder(input: {
  customerId: string;
  items: Array<{ sku: string; quantity: number }>;
  note: string;
  idempotencyKey: string;
}): Promise<Result<StaffOrderResult>> {
  const ctx = await staffContext();
  if (!ctx) return { ok: false, message: NOT_ALLOWED };
  const body = staffOrderInputSchema.safeParse({
    customerId: input.customerId,
    items: input.items,
    ...(input.note.trim() ? { note: input.note } : {}),
    idempotencyKey: input.idempotencyKey,
  });
  if (!body.success) return { ok: false, message: "Revisa el pedido: algo no es válido." };
  try {
    const res = await call(`/v1/orgs/${ctx.orgId}/staff-orders`, ctx.token, {
      method: "POST",
      body: JSON.stringify(body.data),
    });
    if (res.status === 422) {
      return {
        ok: false,
        message: "Algún producto ya no está disponible. Quítalo y vuelve a intentar.",
      };
    }
    if (res.status === 429)
      return { ok: false, message: "Demasiados pedidos seguidos. Espera un momento." };
    if (!res.ok)
      return {
        ok: false,
        message: "No se pudo crear el pedido. Inténtalo de nuevo: no se duplicará.",
      };
    return { ok: true, value: staffOrderResultSchema.parse(await res.json()) };
  } catch {
    return {
      ok: false,
      message: "No se pudo crear el pedido. Inténtalo de nuevo: no se duplicará.",
    };
  }
}
