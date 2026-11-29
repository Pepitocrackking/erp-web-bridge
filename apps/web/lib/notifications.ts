import type { SupabaseClient } from "@supabase/supabase-js";
import {
  NOTIFICATION_TEMPLATES,
  maskPhone,
  normalizePhone,
  templateNameSchema,
  languageCodeSchema,
  type NotificationProviderStatus,
  type NotificationStatus,
  type NotificationTemplateSpec,
} from "@erp-web-bridge/shared-types";

/**
 * Avisos por WhatsApp en el panel: ajustes, plantillas, destinatarios con consentimiento y registro de envíos.
 * Todo se lee y se escribe con el JWT de quien usa la pantalla: RLS decide (administradores del panel; el
 * comprador solo su propia fila). La API solo aporta el estado del proveedor.
 */

export const LOG_PAGE_SIZE = 25;

export interface TemplateRow {
  spec: NotificationTemplateSpec;
  /** Valores efectivos: los de la organización o, si no hay fila, los por defecto. */
  enabled: boolean;
  templateName: string;
  language: string;
  /** true si la organización los personalizó. */
  custom: boolean;
}

export interface RecipientRow {
  id: string;
  kind: "staff" | "customer";
  label: string | null;
  phone: string;
  consentAt: string;
  consentSource: "admin" | "customer_web" | "access_request";
  revokedAt: string | null;
  customerName: string | null;
}

export interface LogRow {
  id: string;
  templateKey: string;
  kind: "staff" | "customer";
  phone: string;
  templateName: string;
  status: NotificationStatus;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}

export const STATUS_LABEL: Record<NotificationStatus, { label: string; style: string }> = {
  pending: { label: "En cola", style: "bg-amber-100 text-amber-800" },
  sending: { label: "Enviando", style: "bg-amber-100 text-amber-800" },
  sent: { label: "Enviado", style: "bg-emerald-100 text-emerald-800" },
  failed: { label: "Falló", style: "bg-red-100 text-red-800" },
  skipped: { label: "Omitido", style: "bg-slate-200 text-slate-700" },
  expired: { label: "Caducó", style: "bg-slate-200 text-slate-700" },
};

export const SOURCE_LABEL: Record<RecipientRow["consentSource"], string> = {
  admin: "Registrado por un administrador",
  customer_web: "Lo dio el propio comprador en la web",
  access_request: "Lo dio al pedir acceso",
};

/** Mensajes para los códigos de error de la base. */
export function notificationErrorMessage(
  error: { code?: string; message?: string } | null | undefined,
): string {
  switch (error?.code) {
    case "23505":
      return "Ese teléfono ya está registrado.";
    case "23514":
      return "Algún dato no es válido: revisa el teléfono (formato internacional) y los nombres.";
    case "42501":
      return "No tienes permiso para hacer esto.";
  }
  if (error?.message === "not_found") return "El aviso no existe.";
  if (error?.message === "not_retryable")
    return "Solo se reintentan los avisos que fallaron o caducaron.";
  return "No se pudo completar la operación. Inténtalo de nuevo.";
}

/** Valida lo que escribe una persona al registrar un teléfono: devuelve el E.164 o el motivo. */
export function parsePhoneInput(raw: string): { phone: string } | { error: string } {
  const phone = normalizePhone(raw);
  if (phone === null) {
    return {
      error: "Teléfono inválido: escríbelo con el código de país, por ejemplo +58 414 1234567.",
    };
  }
  return { phone };
}

/** Valida nombre e idioma de una plantilla escritos por una persona. */
export function parseTemplateInput(
  name: string,
  language: string,
): { name: string; language: string } | { error: string } {
  const n = templateNameSchema.safeParse(name.trim());
  if (!n.success) {
    return {
      error:
        "El nombre de la plantilla solo admite minúsculas, números y guion bajo (como en Meta).",
    };
  }
  const l = languageCodeSchema.safeParse(language.trim());
  if (!l.success) return { error: "El idioma debe ser un código como es o es_ES." };
  return { name: n.data, language: l.data };
}

/** Combina las plantillas del código con lo que personalizó la organización. */
export function mergeTemplates(
  rows: { template_key: string; enabled: boolean; template_name: string; language: string }[],
): TemplateRow[] {
  const byKey = new Map(rows.map((r) => [r.template_key, r]));
  return NOTIFICATION_TEMPLATES.map((spec) => {
    const o = byKey.get(spec.key);
    return {
      spec,
      enabled: o ? o.enabled : true,
      templateName: o ? o.template_name : spec.defaultName,
      language: o ? o.language : spec.defaultLanguage,
      custom: Boolean(o),
    };
  });
}

/** Estado de consentimiento de un destinatario, para mostrarlo. */
export function consentLabel(r: Pick<RecipientRow, "revokedAt">): string {
  return r.revokedAt ? "Consentimiento retirado" : "Con consentimiento";
}

/** Teléfono para el registro de envíos: se enmascara el medio. */
export const logPhone = (phone: string) => maskPhone(phone);

// ---- Lecturas -------------------------------------------------------------------------------------------------

export async function fetchNotificationSettings(
  supabase: SupabaseClient,
  orgId: string,
): Promise<{ enabled: boolean }> {
  const { data, error } = await supabase
    .from("notification_settings")
    .select("enabled")
    .eq("org_id", orgId)
    .maybeSingle();
  if (error) throw error;
  return { enabled: Boolean(data?.enabled) };
}

export async function fetchTemplates(
  supabase: SupabaseClient,
  orgId: string,
): Promise<TemplateRow[]> {
  const { data, error } = await supabase
    .from("notification_templates")
    .select("template_key, enabled, template_name, language")
    .eq("org_id", orgId);
  if (error) throw error;
  return mergeTemplates(data ?? []);
}

interface RecipientDb {
  id: string;
  kind: "staff" | "customer";
  label: string | null;
  phone: string;
  consent_at: string;
  consent_source: RecipientRow["consentSource"];
  revoked_at: string | null;
  customer_id: string | null;
}

export async function fetchRecipients(
  supabase: SupabaseClient,
  orgId: string,
): Promise<RecipientRow[]> {
  const { data, error } = await supabase
    .from("notification_recipients")
    .select("id, kind, label, phone, consent_at, consent_source, revoked_at, customer_id")
    .eq("org_id", orgId)
    .order("created_at", { ascending: true });
  if (error) throw error;
  const rows = (data ?? []) as RecipientDb[];
  const customerIds = [
    ...new Set(rows.map((r) => r.customer_id).filter((v): v is string => Boolean(v))),
  ];
  const names = new Map<string, string>();
  if (customerIds.length > 0) {
    const { data: customers, error: e2 } = await supabase
      .from("b2b_customers")
      .select("id, business_name")
      .eq("org_id", orgId)
      .in("id", customerIds);
    if (e2) throw e2;
    for (const c of customers ?? []) names.set(c.id as string, c.business_name as string);
  }
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    label: r.label,
    phone: r.phone,
    consentAt: r.consent_at,
    consentSource: r.consent_source,
    revokedAt: r.revoked_at,
    customerName: r.customer_id ? (names.get(r.customer_id) ?? null) : null,
  }));
}

export async function fetchLog(
  supabase: SupabaseClient,
  orgId: string,
  page: number,
): Promise<{ rows: LogRow[]; total: number }> {
  const from = Math.max(0, page - 1) * LOG_PAGE_SIZE;
  const { data, error, count } = await supabase
    .from("notification_outbox")
    .select(
      "id, template_key, recipient_kind, phone, template_name, status, attempts, last_error, created_at, sent_at",
      { count: "exact" },
    )
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .range(from, from + LOG_PAGE_SIZE - 1);
  if (error) throw error;
  return {
    total: count ?? 0,
    rows: (data ?? []).map((r) => ({
      id: r.id as string,
      templateKey: r.template_key as string,
      kind: r.recipient_kind as "staff" | "customer",
      phone: r.phone as string,
      templateName: r.template_name as string,
      status: r.status as NotificationStatus,
      attempts: r.attempts as number,
      lastError: (r.last_error as string | null) ?? null,
      createdAt: r.created_at as string,
      sentAt: (r.sent_at as string | null) ?? null,
    })),
  };
}

/** Estado del proveedor según la API (credenciales presentes o no). Si la API no responde, se asume «sin configurar». */
export async function fetchProviderStatus(
  apiUrl: string,
  orgId: string,
  accessToken: string,
): Promise<NotificationProviderStatus | null> {
  try {
    const res = await fetch(`${apiUrl}/v1/orgs/${orgId}/notifications/status`, {
      headers: { authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
    if (!res.ok) return null;
    return (await res.json()) as NotificationProviderStatus;
  } catch {
    return null;
  }
}

/** La fila de avisos del propio comprador (si ya registró un teléfono). */
export async function fetchMyRecipient(
  supabase: SupabaseClient,
  orgId: string,
  userId: string,
): Promise<RecipientRow | null> {
  const { data, error } = await supabase
    .from("notification_recipients")
    .select("id, kind, label, phone, consent_at, consent_source, revoked_at, customer_id")
    .eq("org_id", orgId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const r = data as RecipientDb;
  return {
    id: r.id,
    kind: r.kind,
    label: r.label,
    phone: r.phone,
    consentAt: r.consent_at,
    consentSource: r.consent_source,
    revokedAt: r.revoked_at,
    customerName: null,
  };
}
