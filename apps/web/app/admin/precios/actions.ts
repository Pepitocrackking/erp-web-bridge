"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fetchMembership } from "../../../lib/catalog";
import {
  parseQuantity,
  parseUsd,
  pricingErrorMessage,
  validateTier,
} from "../../../lib/pricing-admin";
import { createClient } from "../../../lib/supabase/server";

const PAGE = "/admin/precios";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (formData: FormData, name: string, max = 200) =>
  String(formData.get(name) ?? "")
    .trim()
    .slice(0, max);

/** Vuelve a la página conservando la lista y las búsquedas, con un aviso (`ok`) o un error. */
function back(formData: FormData, extra: Record<string, string>): never {
  const params = new URLSearchParams();
  for (const key of ["list", "q", "cq"]) {
    const value = text(formData, key, 80);
    if (value) params.set(key, value);
  }
  for (const [k, v] of Object.entries(extra)) params.set(k, v);
  redirect(`${PAGE}?${params.toString()}`);
}

/** Quien administra: sesión válida y rol owner o admin. RLS vuelve a comprobarlo en cada escritura. */
async function adminContext() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const membership = await fetchMembership(supabase, user.id);
  if (!membership) redirect("/acceso");
  if (membership.role !== "owner" && membership.role !== "admin") redirect("/catalogo");
  return { supabase, orgId: membership.orgId };
}

function done(formData: FormData, ok: string): never {
  revalidatePath(PAGE);
  back(formData, { ok });
}

export async function createList(formData: FormData) {
  const { supabase, orgId } = await adminContext();
  const code = text(formData, "code", 40).toUpperCase();
  const name = text(formData, "name", 120);
  if (!code || !name) back(formData, { error: "Indica el código y el nombre de la lista." });
  const { error } = await supabase.from("price_lists").insert({ org_id: orgId, code, name });
  if (error) back(formData, { error: pricingErrorMessage(error) });
  done(formData, `Lista ${code} creada.`);
}

export async function renameList(formData: FormData) {
  const { supabase, orgId } = await adminContext();
  const listId = text(formData, "listId", 40);
  const name = text(formData, "name", 120);
  if (!UUID.test(listId) || !name) back(formData, { error: "Indica el nombre de la lista." });
  const { error } = await supabase
    .from("price_lists")
    .update({ name })
    .eq("org_id", orgId)
    .eq("id", listId);
  if (error) back(formData, { error: pricingErrorMessage(error) });
  done(formData, "Lista renombrada.");
}

export async function deleteList(formData: FormData) {
  const { supabase, orgId } = await adminContext();
  const listId = text(formData, "listId", 40);
  if (!UUID.test(listId)) back(formData, { error: "Lista no válida." });
  const { data: list } = await supabase
    .from("price_lists")
    .select("is_default")
    .eq("org_id", orgId)
    .eq("id", listId)
    .maybeSingle();
  if (list?.is_default) back(formData, { error: "La lista por defecto no se puede borrar." });
  const { error } = await supabase
    .from("price_lists")
    .delete()
    .eq("org_id", orgId)
    .eq("id", listId);
  if (error) back(formData, { error: pricingErrorMessage(error) });
  // Si se estaba viendo la lista borrada, se suelta la selección.
  if (text(formData, "list", 40) === listId) formData.delete("list");
  done(formData, "Lista eliminada con sus precios y tramos.");
}

export async function assignList(formData: FormData) {
  const { supabase, orgId } = await adminContext();
  const customerId = text(formData, "customerId", 40);
  const listId = text(formData, "priceListId", 40);
  if (!UUID.test(customerId) || (listId && !UUID.test(listId))) {
    back(formData, { error: "Cliente o lista no válidos." });
  }
  const { data, error } = await supabase
    .from("b2b_customers")
    .update({ price_list_id: listId || null })
    .eq("org_id", orgId)
    .eq("id", customerId)
    .select("id");
  if (error) back(formData, { error: pricingErrorMessage(error) });
  if (!data || data.length === 0) back(formData, { error: "No se encontró el cliente." });
  done(formData, "Lista asignada.");
}

export async function saveListPrice(formData: FormData) {
  const { supabase, orgId } = await adminContext();
  const listId = text(formData, "list", 40);
  const productId = text(formData, "productId", 40);
  if (!UUID.test(listId) || !UUID.test(productId)) back(formData, { error: "Datos no válidos." });

  const raw = text(formData, "priceUsd", 20);
  if (raw === "") {
    // Campo vacío = quitar el precio propio de la lista (vuelve a cobrar el precio base).
    const { error } = await supabase
      .from("product_prices")
      .delete()
      .eq("org_id", orgId)
      .eq("price_list_id", listId)
      .eq("product_id", productId);
    if (error) back(formData, { error: pricingErrorMessage(error) });
    done(formData, "Precio de lista quitado: se cobra el precio base.");
  }
  const price = parseUsd(raw);
  if (price === null) back(formData, { error: "Precio no válido (ejemplo: 8,50)." });
  const { error } = await supabase
    .from("product_prices")
    .upsert(
      { org_id: orgId, product_id: productId, price_list_id: listId, price_usd: price },
      { onConflict: "product_id,price_list_id" },
    );
  if (error) back(formData, { error: pricingErrorMessage(error) });
  done(formData, "Precio de lista guardado.");
}

export async function addTier(formData: FormData) {
  const { supabase, orgId } = await adminContext();
  const listId = text(formData, "list", 40);
  const productId = text(formData, "productId", 40);
  if (!UUID.test(listId) || !UUID.test(productId)) back(formData, { error: "Datos no válidos." });
  const minQuantity = parseQuantity(text(formData, "minQuantity", 20));
  const price = parseUsd(text(formData, "priceUsd", 20));
  if (minQuantity === null) back(formData, { error: "Cantidad mínima no válida (mayor que 0)." });
  if (price === null) back(formData, { error: "Precio no válido (ejemplo: 8,50)." });

  // Precio de partida de la lista (el de la lista o, si no tiene, el base) y tramos actuales.
  const [{ data: product }, { data: listPrice }, { data: tiers }] = await Promise.all([
    supabase.from("products").select("price_usd").eq("org_id", orgId).eq("id", productId).single(),
    supabase
      .from("product_prices")
      .select("price_usd")
      .eq("org_id", orgId)
      .eq("price_list_id", listId)
      .eq("product_id", productId)
      .maybeSingle(),
    supabase
      .from("product_price_tiers")
      .select("min_quantity, price_usd")
      .eq("org_id", orgId)
      .eq("price_list_id", listId)
      .eq("product_id", productId),
  ]);
  if (!product) back(formData, { error: "No se encontró el producto." });
  const starting = Number(listPrice?.price_usd ?? product!.price_usd);
  const existing = (tiers ?? [])
    .map((t) => ({ minQuantity: Number(t.min_quantity), priceUsd: Number(t.price_usd) }))
    .filter((t) => t.minQuantity !== minQuantity);
  const invalid = validateTier(existing, { minQuantity: minQuantity!, priceUsd: price! }, starting);
  if (invalid) back(formData, { error: invalid });

  const { error } = await supabase.from("product_price_tiers").insert({
    org_id: orgId,
    product_id: productId,
    price_list_id: listId,
    min_quantity: minQuantity,
    price_usd: price,
  });
  if (error) back(formData, { error: pricingErrorMessage(error) });
  done(formData, "Tramo agregado.");
}

export async function deleteTier(formData: FormData) {
  const { supabase, orgId } = await adminContext();
  const tierId = text(formData, "tierId", 40);
  if (!UUID.test(tierId)) back(formData, { error: "Tramo no válido." });
  const { error } = await supabase
    .from("product_price_tiers")
    .delete()
    .eq("org_id", orgId)
    .eq("id", tierId);
  if (error) back(formData, { error: pricingErrorMessage(error) });
  done(formData, "Tramo eliminado.");
}
