"use server";

import { redirect } from "next/navigation";
import { accessErrorMessage, readAccessFields, type AccessFields } from "../../lib/access";
import { parsePhoneInput } from "../../lib/notifications";
import type { FormState } from "../../lib/form-state";
import { createClient } from "../../lib/supabase/server";

export async function requestAccess(
  _prev: FormState<AccessFields>,
  formData: FormData,
): Promise<FormState<AccessFields>> {
  // Todo error devuelve lo escrito: React 19 vacía el formulario al terminar la acción.
  const fields = readAccessFields(formData);
  const fail = (error: string): FormState<AccessFields> => ({ error, fields });

  const slug = fields.empresa.trim();
  const taxId = fields.taxId.trim();
  const businessName = fields.businessName.trim();
  if (!slug) return fail("Escribe el código de la empresa.");
  if (!taxId) return fail("Escribe tu RIF o cédula.");

  // Teléfono y consentimiento van juntos o no van: un número sin consentimiento nunca se guarda.
  const rawPhone = fields.whatsappPhone.trim();
  let phone: string | null = null;
  if (rawPhone) {
    const parsed = parsePhoneInput(rawPhone);
    if ("error" in parsed) return fail(parsed.error);
    if (!fields.whatsappConsent) return fail(accessErrorMessage("consent_required"));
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
  if (error) return fail(accessErrorMessage(error.message));
  redirect("/acceso");
}
