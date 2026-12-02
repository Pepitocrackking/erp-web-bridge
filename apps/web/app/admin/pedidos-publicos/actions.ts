"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fetchMembership } from "../../../lib/catalog";
import { parsePublicSettings } from "../../../lib/public-settings";
import { createClient } from "../../../lib/supabase/server";

const PAGE = "/admin/pedidos-publicos";

/** Guarda los ajustes de la organización del administrador. RLS vuelve a comprobar que es owner o admin. */
export async function savePublicOrderSettings(formData: FormData) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const membership = await fetchMembership(supabase, user.id);
  if (!membership) redirect("/acceso");
  if (membership.role !== "owner" && membership.role !== "admin") redirect("/catalogo");

  const parsed = parsePublicSettings({
    enabled: formData.get("enabled"),
    customerId: formData.get("customer_id"),
    helpPhone: formData.get("help_phone"),
  });
  if (!parsed.ok) redirect(`${PAGE}?error=${encodeURIComponent(parsed.message)}`);

  const { error } = await supabase.from("public_order_settings").upsert(
    {
      org_id: membership.orgId,
      enabled: parsed.value.enabled,
      customer_id: parsed.value.customerId,
      help_phone: parsed.value.helpPhone,
    },
    { onConflict: "org_id" },
  );
  if (error) {
    redirect(
      `${PAGE}?error=${encodeURIComponent("No se pudo guardar. Revisa que el cliente exista e inténtalo de nuevo.")}`,
    );
  }
  revalidatePath(PAGE);
  redirect(`${PAGE}?ok=1`);
}
