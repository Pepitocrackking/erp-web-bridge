import { z } from "zod";

/**
 * Contratos del panel de conversaciones del bot de WhatsApp (Fase 18.5): lista de conversaciones, el hilo de una,
 * «tomar el control» (el bot calla y escribe una persona de la tienda) y devolverlo al bot.
 */

/** Teléfono en la URL: solo dígitos, sin «+» (E.164 sin el signo). */
export const phoneDigitsSchema = z.string().regex(/^[1-9][0-9]{7,14}$/, "Teléfono inválido");

export const conversationModeSchema = z.enum(["bot", "human"]);
export type ConversationMode = z.infer<typeof conversationModeSchema>;

export const handoffReasonSchema = z.enum(["requested", "misses", "credit", "blocked"]);

/** Quién es la persona que escribe, según lo que la tienda sabe de ella. */
export const conversationContactKindSchema = z.enum(["customer", "consumer", "unknown"]);

export const conversationSummarySchema = z.strictObject({
  /** E.164 con «+». */
  phone: z.string(),
  /** Razón social del comprador o nombre del consumidor final; null si aún no se sabe quién es. */
  name: z.string().nullable(),
  contactKind: conversationContactKindSchema,
  mode: conversationModeSchema,
  handoffReason: handoffReasonSchema.nullable(),
  handoffAt: z.iso.datetime({ offset: true }).nullable(),
  /** Último mensaje del cliente (de él cuenta la ventana de 24 h). */
  lastInboundAt: z.iso.datetime({ offset: true }).nullable(),
  /** Pasaron menos de 24 h desde el último mensaje del cliente: se le puede escribir con texto libre. */
  windowOpen: z.boolean(),
  preview: z.string().nullable(),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;

export const conversationListSchema = z.strictObject({
  items: z.array(conversationSummarySchema),
});
export type ConversationList = z.infer<typeof conversationListSchema>;

export const threadMessageSchema = z.strictObject({
  id: z.string(),
  direction: z.enum(["in", "out"]),
  /** Quién lo escribió: el cliente, el bot o una persona de la tienda. */
  author: z.enum(["customer", "bot", "staff"]),
  at: z.iso.datetime({ offset: true }),
  text: z.string(),
  /** Estado del envío (solo salientes): pending, sending, sent, failed, expired, skipped. */
  status: z.string().nullable(),
  /**
   * Entrega según Meta (solo salientes ya enviados): sent (salió, aún sin aviso), delivered (✓✓), read (leído) o failed
   * (Meta lo aceptó pero no pudo entregarlo).
   */
  delivery: z.enum(["sent", "delivered", "read", "failed"]).nullable(),
  /** Si la entrega falló: el motivo que dio Meta (código y título). */
  deliveryError: z.string().nullable(),
  /** Salió la plantilla de reapertura en lugar del contenido. */
  viaTemplate: z.boolean(),
  error: z.string().nullable(),
});
export type ThreadMessage = z.infer<typeof threadMessageSchema>;

export const conversationThreadSchema = z.strictObject({
  conversation: conversationSummarySchema,
  messages: z.array(threadMessageSchema),
});
export type ConversationThread = z.infer<typeof conversationThreadSchema>;

export const staffMessageInputSchema = z.strictObject({
  text: z
    .string()
    .transform((s) => s.trim())
    .pipe(z.string().min(1, "Escribe un mensaje").max(1000, "Máximo 1000 caracteres")),
});
export type StaffMessageInput = z.infer<typeof staffMessageInputSchema>;

export const staffMessageResultSchema = z.strictObject({
  id: z.string(),
  /** text: llega el texto. template: la ventana de 24 h cerró; solo llega la plantilla para reabrir la conversación. */
  deliveredAs: z.enum(["text", "template"]),
});
export type StaffMessageResult = z.infer<typeof staffMessageResultSchema>;

export const conversationModeResultSchema = z.strictObject({
  phone: z.string(),
  mode: conversationModeSchema,
  /** false: ya estaba en ese modo. */
  changed: z.boolean(),
});
export type ConversationModeResult = z.infer<typeof conversationModeResultSchema>;
