"use server";

import { redirect } from "next/navigation";
import { accessErrorMessage } from "../../lib/access";
import { parsePhoneInput } from "../../lib/notifications";
import type { FormState } from "../../lib/form-state";
import { createClient } from "../../lib/supabase/server";

export async function requestAccess(_prev: FormState, formData: FormData): Promise<FormState> {
  const slug = String(formData.get("empresa") ?? "").trim();
  const taxId = String(formData.get("taxId") ?? "").trim();
  const businessName = String(formData.get("businessName") ?? "").trim();
  if (!slug) return { error: "Escribe el código de la empresa." };
  if (!taxId) return { error: "Escribe tu RIF o cédula." };

  // Teléfono y consentimiento van juntos o no van: un número sin consentimiento nunca se guarda.
  const rawPhone = String(formData.get("whatsappPhone") ?? "").trim();
  const consent = formData.get("whatsappConsent") === "on";
  let phone: string | null = null;
  if (rawPhone) {
    const parsed = parsePhoneInput(rawPhone);
    if ("error" in parsed) return { error: parsed.error };
    if (!consent) return { error: accessErrorMessage("consent_required") };
    phone = parsed.phone;
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("request_customer_access", {
    p_org_slug: slug,
    p_tax_id: taxId,
    p_business_name: businessName || null,
    p_whatsapp_phone: phone,
    p_whatsapp_consent: phone !== null,
  });
  if (error) return { error: accessErrorMessage(error.message) };
  redirect("/acceso");
}
