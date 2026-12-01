"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { StaffMessageResult } from "@erp-web-bridge/shared-types";
import { apiUrl } from "../../../lib/api-url";
import { fetchMembership } from "../../../lib/catalog";
import { apiErrorText, parsePhoneParam } from "../../../lib/conversations";
import { createClient } from "../../../lib/supabase/server";

const PAGE = "/admin/conversaciones";

function back(digits: string | null, extra: Record<string, string>): never {
  const params = new URLSearchParams();
  if (digits) params.set("phone", digits);
  for (const [k, v] of Object.entries(extra)) params.set(k, v);
  revalidatePath(PAGE);
  redirect(`${PAGE}?${params.toString()}`);
}

/**
 * Llama a la API con el JWT de la sesión: ella comprueba que sea personal de la organización y de qué organización es
 * la conversación. Aquí solo se exige sesión y que no sea un comprador.
 */
async function call(
  formData: FormData,
  tail: "take" | "release" | "messages",
  body?: Record<string, unknown>,
): Promise<{ digits: string; ok: boolean; status: number; json: unknown }> {
  const digits = parsePhoneParam(String(formData.get("phone") ?? ""));
  if (!digits) back(null, { error: "Conversación no válida." });

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const membership = await fetchMembership(supabase, user.id);
  if (!membership) redirect("/acceso");
  if (membership.role === "customer") redirect("/catalogo");
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) redirect("/login");

  try {
    const res = await fetch(
      `${apiUrl()}/v1/orgs/${membership.orgId}/whatsapp/conversations/${digits}/${tail}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${session.access_token}`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      },
    );
    return { digits, ok: res.ok, status: res.status, json: await res.json().catch(() => null) };
  } catch {
    back(digits, { error: "No se pudo contactar a la API. Inténtalo de nuevo." });
  }
}

export async function takeControl(formData: FormData) {
  const r = await call(formData, "take");
  if (!r.ok) back(r.digits, { error: apiErrorText(r.json, "No se pudo tomar el control.") });
  back(r.digits, { ok: "Tomaste el control: el bot ya no contesta a este cliente." });
}

export async function releaseControl(formData: FormData) {
  const r = await call(formData, "release");
  if (!r.ok) back(r.digits, { error: apiErrorText(r.json, "No se pudo devolver al bot.") });
  back(r.digits, { ok: "Devuelto al bot: arranca de nuevo desde el menú." });
}

export async function sendStaffMessage(formData: FormData) {
  const text = String(formData.get("text") ?? "");
  const r = await call(formData, "messages", { text });
  if (!r.ok) back(r.digits, { error: apiErrorText(r.json, "No se pudo enviar el mensaje.") });
  const result = r.json as StaffMessageResult | null;
  if (result?.deliveredAs === "template") {
    back(r.digits, {
      ok: "Pasaron más de 24 horas: WhatsApp solo permite una plantilla. Se envió la plantilla para reabrir la conversación; tu texto no se entregó. Cuando el cliente responda, escríbele de nuevo.",
    });
  }
  back(r.digits, { ok: "Mensaje enviado." });
}
