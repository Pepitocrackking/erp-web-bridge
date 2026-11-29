"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fetchMembership } from "../../../lib/catalog";
import { notificationErrorMessage, parsePhoneInput } from "../../../lib/notifications";
import { createClient } from "../../../lib/supabase/server";

const PAGE = "/cuenta/notificaciones";

function go(params: Record<string, string>): never {
  redirect(`${PAGE}?${new URLSearchParams(params).toString()}`);
}

/** El comprador de la sesión. Cada escritura la vuelve a comprobar RLS: solo su propia fila. */
async function buyerContext() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const membership = await fetchMembership(supabase, user.id);
  if (!membership) redirect("/acceso");
  if (membership.role !== "customer" || !membership.customerId) redirect("/catalogo");
  return { supabase, user, orgId: membership.orgId, customerId: membership.customerId };
}

/**
 * Registra (o cambia) el teléfono del comprador. Exige marcar el consentimiento cada vez: guardar un número sin esa
 * marca nunca ocurre. Si había retirado el consentimiento, esto lo vuelve a dar.
 */
export async function saveMyPhone(formData: FormData) {
  const { supabase, user, orgId, customerId } = await buyerContext();
  const phone = parsePhoneInput(String(formData.get("phone") ?? ""));
  if ("error" in phone) go({ error: phone.error });
  if (formData.get("consent") !== "on") {
    go({ error: "Para recibir avisos debes marcar que das tu consentimiento." });
  }
  const { data: existing } = await supabase
    .from("notification_recipients")
    .select("id")
    .eq("org_id", orgId)
    .eq("user_id", user.id)
    .maybeSingle();
  const { error } = existing
    ? await supabase
        .from("notification_recipients")
        .update({ phone: phone.phone, consent_at: new Date().toISOString(), revoked_at: null })
        .eq("id", existing.id as string)
    : await supabase.from("notification_recipients").insert({
        org_id: orgId,
        kind: "customer",
        user_id: user.id,
        customer_id: customerId,
        phone: phone.phone,
        consent_source: "customer_web",
      });
  if (error) go({ error: notificationErrorMessage(error) });
  revalidatePath(PAGE);
  go({ ok: "Listo: recibirás los avisos de tus pedidos por WhatsApp." });
}

/** Retira el consentimiento: deja de recibir avisos. El registro de que lo dio y lo retiró se conserva. */
export async function revokeMyConsent() {
  const { supabase, user, orgId } = await buyerContext();
  const { error } = await supabase
    .from("notification_recipients")
    .update({ revoked_at: new Date().toISOString() })
    .eq("org_id", orgId)
    .eq("user_id", user.id);
  if (error) go({ error: notificationErrorMessage(error) });
  revalidatePath(PAGE);
  go({ ok: "Listo: no recibirás más avisos por WhatsApp." });
}
