"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { NOTIFICATION_TEMPLATE_KEYS } from "@erp-web-bridge/shared-types";
import { fetchMembership } from "../../../lib/catalog";
import {
  notificationErrorMessage,
  parsePhoneInput,
  parseTemplateInput,
} from "../../../lib/notifications";
import { createClient } from "../../../lib/supabase/server";

const PAGE = "/admin/notificaciones";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (formData: FormData, name: string, max = 200) =>
  String(formData.get(name) ?? "")
    .trim()
    .slice(0, max);

function back(formData: FormData, extra: Record<string, string>): never {
  const params = new URLSearchParams();
  const page = text(formData, "page", 6);
  if (/^[1-9][0-9]*$/.test(page)) params.set("page", page);
  for (const [k, v] of Object.entries(extra)) params.set(k, v);
  redirect(`${PAGE}?${params.toString()}`);
}

function done(formData: FormData, ok: string): never {
  revalidatePath(PAGE);
  back(formData, { ok });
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

/** Enciende o apaga los avisos de la organización. */
export async function saveEnabled(formData: FormData) {
  const { supabase, orgId } = await adminContext();
  const enabled = formData.get("enabled") === "on";
  const { error } = await supabase
    .from("notification_settings")
    .upsert({ org_id: orgId, enabled }, { onConflict: "org_id" });
  if (error) back(formData, { error: notificationErrorMessage(error) });
  done(formData, enabled ? "Avisos por WhatsApp activados." : "Avisos por WhatsApp apagados.");
}

/** Guarda el nombre, el idioma y si está activa una plantilla. */
export async function saveTemplate(formData: FormData) {
  const { supabase, orgId } = await adminContext();
  const key = text(formData, "templateKey", 60);
  if (!(NOTIFICATION_TEMPLATE_KEYS as readonly string[]).includes(key)) {
    back(formData, { error: "Plantilla no válida." });
  }
  const parsed = parseTemplateInput(text(formData, "name", 600), text(formData, "language", 20));
  if ("error" in parsed) back(formData, { error: parsed.error });
  const { error } = await supabase.from("notification_templates").upsert(
    {
      org_id: orgId,
      template_key: key,
      enabled: formData.get("enabled") === "on",
      template_name: parsed.name,
      language: parsed.language,
    },
    { onConflict: "org_id,template_key" },
  );
  if (error) back(formData, { error: notificationErrorMessage(error) });
  done(formData, "Plantilla guardada.");
}

/** Vuelve una plantilla a sus valores por defecto. */
export async function resetTemplate(formData: FormData) {
  const { supabase, orgId } = await adminContext();
  const key = text(formData, "templateKey", 60);
  const { error } = await supabase
    .from("notification_templates")
    .delete()
    .eq("org_id", orgId)
    .eq("template_key", key);
  if (error) back(formData, { error: notificationErrorMessage(error) });
  done(formData, "Plantilla restaurada.");
}

/** Registra a una persona del personal. El administrador confirma que ella aceptó recibir avisos. */
export async function addStaffRecipient(formData: FormData) {
  const { supabase, orgId } = await adminContext();
  const phone = parsePhoneInput(text(formData, "phone", 40));
  if ("error" in phone) back(formData, { error: phone.error });
  if (formData.get("consent") !== "on") {
    back(formData, { error: "Confirma que esa persona aceptó recibir avisos por WhatsApp." });
  }
  const { error } = await supabase.from("notification_recipients").insert({
    org_id: orgId,
    kind: "staff",
    label: text(formData, "label", 100) || null,
    phone: phone.phone,
    consent_source: "admin",
  });
  if (error) back(formData, { error: notificationErrorMessage(error) });
  done(formData, "Destinatario agregado.");
}

/** Pausa o reanuda a una persona del personal sin borrar el registro de su consentimiento. */
export async function setStaffActive(formData: FormData) {
  const { supabase, orgId } = await adminContext();
  const id = text(formData, "id", 40);
  if (!UUID.test(id)) back(formData, { error: "Destinatario no válido." });
  const active = formData.get("active") === "1";
  const { error } = await supabase
    .from("notification_recipients")
    .update({ revoked_at: active ? null : new Date().toISOString() })
    .eq("org_id", orgId)
    .eq("kind", "staff")
    .eq("id", id);
  if (error) back(formData, { error: notificationErrorMessage(error) });
  done(formData, active ? "Avisos reanudados." : "Avisos pausados.");
}

/** Borra a un destinatario (personal, o un comprador que lo pidió). */
export async function removeRecipient(formData: FormData) {
  const { supabase, orgId } = await adminContext();
  const id = text(formData, "id", 40);
  if (!UUID.test(id)) back(formData, { error: "Destinatario no válido." });
  const { error } = await supabase
    .from("notification_recipients")
    .delete()
    .eq("org_id", orgId)
    .eq("id", id);
  if (error) back(formData, { error: notificationErrorMessage(error) });
  done(formData, "Destinatario eliminado.");
}

/** Vuelve a poner en cola un aviso que falló o caducó. */
export async function retryNotification(formData: FormData) {
  const { supabase } = await adminContext();
  const id = text(formData, "id", 40);
  if (!UUID.test(id)) back(formData, { error: "Aviso no válido." });
  const { error } = await supabase.rpc("retry_notification", { p_id: id });
  if (error) back(formData, { error: notificationErrorMessage(error) });
  done(formData, "El aviso volvió a la cola.");
}
