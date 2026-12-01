import { z } from "zod";

/**
 * Notificaciones por WhatsApp (Fase 14): eventos, plantillas y teléfonos.
 *
 * WhatsApp Cloud API solo permite iniciar una conversación con **plantillas aprobadas** por Meta. Cada plantilla
 * tiene un nombre, un idioma y parámetros posicionales ({{1}}, {{2}}...). Este archivo es la única fuente de
 * verdad de qué plantillas existen, qué parámetros lleva cada una y el texto que debe aprobarse en Meta; lo usan
 * la API (para armar el envío), el panel (para mostrar y editar) y la documentación.
 */

/** Hechos del negocio que pueden generar un aviso. */
export const NOTIFICATION_EVENTS = [
  "order_received",
  "order_synced",
  "order_rejected",
  "access_approved",
  "agent_offline",
  "conversation_handoff",
] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

export const notificationEventSchema = z.enum(NOTIFICATION_EVENTS);

/** A quién va dirigido un aviso: el comprador (cliente B2B) o el personal del comercio. */
export const NOTIFICATION_AUDIENCES = ["customer", "staff"] as const;
export type NotificationAudience = (typeof NOTIFICATION_AUDIENCES)[number];

export interface NotificationTemplateSpec {
  /** Clave estable: evento + destinatario. Es la clave de `notification_templates` en la base. */
  key: string;
  event: NotificationEvent;
  audience: NotificationAudience;
  /** Título para el panel. */
  label: string;
  /** Nombre por defecto de la plantilla en Meta (minúsculas, números y _). */
  defaultName: string;
  /** Idioma por defecto (código de WhatsApp). */
  defaultLanguage: string;
  /** Nombre de cada parámetro posicional, en orden: {{1}} es el primero. */
  params: readonly string[];
  /** Texto del cuerpo que se envía a aprobar en Meta; {{n}} son los parámetros. Sin saltos de línea. */
  body: string;
}

export const NOTIFICATION_TEMPLATES = [
  {
    key: "order_received_customer",
    event: "order_received",
    audience: "customer",
    label: "Pedido recibido (al comprador)",
    defaultName: "erp_bridge_pedido_recibido",
    defaultLanguage: "es",
    params: ["pedido", "total"],
    body: "Recibimos tu pedido {{1}} por {{2}}. Te avisaremos cuando llegue al sistema del comercio.",
  },
  {
    key: "order_received_staff",
    event: "order_received",
    audience: "staff",
    label: "Pedido recibido (al personal)",
    defaultName: "erp_bridge_nuevo_pedido",
    defaultLanguage: "es",
    params: ["cliente", "pedido", "total"],
    body: "Nuevo pedido recibido en la tienda. Número de pedido: {{2}}. Cliente: {{1}}. Total del pedido: {{3}}. Revisa el detalle en el panel de administración.",
  },
  {
    key: "order_synced_customer",
    event: "order_synced",
    audience: "customer",
    label: "Pedido enviado al ERP (al comprador)",
    defaultName: "erp_bridge_pedido_en_erp",
    defaultLanguage: "es",
    params: ["pedido", "referencia"],
    body: "Tu pedido {{1}} ya está en el sistema del comercio (referencia {{2}}).",
  },
  {
    key: "order_rejected_customer",
    event: "order_rejected",
    audience: "customer",
    label: "Pedido rechazado (al comprador)",
    defaultName: "erp_bridge_pedido_rechazado",
    defaultLanguage: "es",
    params: ["pedido"],
    body: "No pudimos procesar tu pedido {{1}}. El comercio se pondrá en contacto contigo.",
  },
  {
    key: "order_rejected_staff",
    event: "order_rejected",
    audience: "staff",
    label: "Pedido rechazado por el ERP (al personal)",
    defaultName: "erp_bridge_pedido_error",
    defaultLanguage: "es",
    params: ["cliente", "pedido", "motivo"],
    body: "Atención: el ERP rechazó un pedido. Número de pedido: {{2}}. Cliente: {{1}}. Motivo del rechazo: {{3}}. Revisa el pedido y reintenta desde el panel de administración.",
  },
  {
    key: "access_approved_customer",
    event: "access_approved",
    audience: "customer",
    label: "Acceso aprobado (al comprador)",
    defaultName: "erp_bridge_acceso_aprobado",
    defaultLanguage: "es",
    params: ["comercio"],
    body: "Tu acceso a {{1}} fue aprobado. Ya puedes hacer tus pedidos.",
  },
  {
    key: "agent_offline_staff",
    event: "agent_offline",
    audience: "staff",
    label: "Agente sin conexión (al personal)",
    defaultName: "erp_bridge_agente_sin_conexion",
    defaultLanguage: "es",
    params: ["comercio", "minutos"],
    body: "El agente local de {{1}} no da señales desde hace {{2}} min. El catálogo muestra el último estado válido.",
  },
  {
    key: "conversation_handoff_staff",
    event: "conversation_handoff",
    audience: "staff",
    label: "Un cliente necesita a una persona en el chat (al personal)",
    defaultName: "erp_bridge_conversacion_asesor",
    defaultLanguage: "es",
    params: ["cliente", "motivo"],
    body: "Un cliente necesita que una persona lo atienda por WhatsApp. Cliente: {{1}}. Motivo: {{2}}. Entra a Conversaciones en el panel de administración para atenderlo.",
  },
] as const satisfies readonly NotificationTemplateSpec[];

/** Por qué el bot pasó una conversación a una persona, en palabras para el aviso (sin tecnicismos). */
export const HANDOFF_REASON_TEXT: Record<string, string> = {
  requested: "pidió hablar con una persona",
  misses: "el asistente no entendió sus mensajes",
  credit: "su pedido supera el crédito disponible",
  blocked: "no se pudo identificar su número",
};

export type NotificationTemplateKey = (typeof NOTIFICATION_TEMPLATES)[number]["key"];

export const NOTIFICATION_TEMPLATE_KEYS = NOTIFICATION_TEMPLATES.map((t) => t.key) as [
  NotificationTemplateKey,
  ...NotificationTemplateKey[],
];

export function templateSpec(key: string): NotificationTemplateSpec | undefined {
  return NOTIFICATION_TEMPLATES.find((t) => t.key === key);
}

/** Plantillas que genera un evento, con su destinatario. */
export function templatesForEvent(event: NotificationEvent): readonly NotificationTemplateSpec[] {
  return NOTIFICATION_TEMPLATES.filter((t) => t.event === event);
}

// ---- Teléfonos ---------------------------------------------------------------------------------------------------

/** E.164: «+» y de 8 a 15 dígitos, sin ceros a la izquierda del código de país. */
export const E164_PATTERN = /^\+[1-9][0-9]{7,14}$/;

/**
 * Limpia lo que escribe una persona (espacios, guiones, puntos y paréntesis) y devuelve el número en E.164, o null
 * si no lo es. Exige el «+» y el código de país: adivinar el país de un número local enviaría avisos a un
 * desconocido. «00» como prefijo internacional se acepta como «+».
 */
export function normalizePhone(raw: string): string | null {
  let s = raw.trim().replace(/[\s\-.()]/g, "");
  if (s.startsWith("00")) s = `+${s.slice(2)}`;
  return E164_PATTERN.test(s) ? s : null;
}

export const phoneSchema = z.string().transform((v, ctx) => {
  const n = normalizePhone(v);
  if (n === null) {
    ctx.addIssue({
      code: "custom",
      message: "Teléfono inválido: usa el formato internacional, p. ej. +584141234567",
    });
    return z.NEVER;
  }
  return n;
});

/** Oculta el medio de un teléfono para mostrarlo en el registro: +58414***4567. */
export function maskPhone(e164: string): string {
  if (e164.length < 9) return "***";
  return `${e164.slice(0, 6)}***${e164.slice(-4)}`;
}

// ---- Plantillas: nombre, idioma y parámetros ------------------------------------------------------------------

/** Nombre de plantilla de Meta: minúsculas, números y guion bajo, hasta 255 caracteres (Meta admite 512; PostgreSQL limita las repeticiones de una expresión regular a 255). */
export const templateNameSchema = z
  .string()
  .regex(/^[a-z0-9_]{1,255}$/, "Solo minúsculas, números y _");

/** Código de idioma de WhatsApp: es, es_ES, en_US... */
export const languageCodeSchema = z
  .string()
  .regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, "Código de idioma como es o es_ES");

/**
 * Un parámetro de plantilla no admite saltos de línea ni tabuladores, ni más de 4 espacios seguidos, y tiene un
 * máximo de 1024 caracteres en total en el cuerpo. Se recorta a 200 para dejar margen.
 */
export function sanitizeTemplateParam(value: string): string {
  const s = value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  const clipped = [...s].slice(0, 200).join("");
  return clipped === "" ? "-" : clipped; // un parámetro vacío lo rechaza WhatsApp
}

/** Cuerpo de la plantilla con los parámetros puestos (para el panel, el simulador y las pruebas). */
export function renderTemplateBody(
  spec: NotificationTemplateSpec,
  params: readonly string[],
): string {
  return spec.body.replace(/\{\{(\d+)\}\}/g, (_, n: string) => params[Number(n) - 1] ?? "");
}

// ---- Ajustes y registro (lo que lee y escribe el panel) -----------------------------------------------------------

export const NOTIFICATION_STATUSES = [
  "pending",
  "sending",
  "sent",
  "failed",
  "skipped",
  "expired",
] as const;
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number];

export const notificationTemplateSettingSchema = z.object({
  template_key: z.enum(NOTIFICATION_TEMPLATE_KEYS),
  enabled: z.boolean(),
  template_name: templateNameSchema,
  language: languageCodeSchema,
});
export type NotificationTemplateSetting = z.infer<typeof notificationTemplateSettingSchema>;

/** Identificador corto de un pedido para los mensajes: los 8 primeros caracteres del UUID, en mayúsculas. */
export function shortOrderId(orderId: string): string {
  return orderId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

/** Estado del proveedor de avisos que ve el panel (sin secretos). */
export const notificationProviderStatusSchema = z.object({
  /** Canal: whatsapp_cloud. */
  channel: z.string(),
  /** false si la API no tiene credenciales: los avisos esperan en la cola. */
  configured: z.boolean(),
  /** Servidor al que se envía (graph.facebook.com, o el simulador en pruebas). */
  host: z.string(),
});
export type NotificationProviderStatus = z.infer<typeof notificationProviderStatusSchema>;

// ---- Conversación del bot (Fase 18) -----------------------------------------------------------------------------

/**
 * Plantilla con la que una persona de la tienda reabre una conversación cuando ya pasaron las 24 h desde el último
 * mensaje del cliente (fuera de esa ventana WhatsApp solo admite plantillas). No es un aviso de un evento: no está en
 * {@link NOTIFICATION_TEMPLATES}, pero se crea y se aprueba en Meta igual (`scripts/whatsapp-create-templates.cjs`).
 */
export const CHAT_REOPEN_TEMPLATE = {
  key: "chat_reopen",
  label: "Reabrir la conversación (fuera de la ventana de 24 h)",
  defaultName: "erp_bridge_reanudar_chat",
  defaultLanguage: "es",
  params: ["comercio"],
  body: "Tienes un mensaje nuevo de {{1}}. Responde a este mensaje para continuar la conversación.",
} as const;
