/**
 * Puerto `Notifier`: lo único que el resto de la API sabe de «enviar un aviso». Hoy hay un proveedor
 * (WhatsApp Cloud API de Meta, `whatsapp-cloud.notifier.ts`); otro canal (correo, SMS) se añade implementando esta
 * interfaz, sin tocar eventos, cola ni panel.
 */

/** Un mensaje de plantilla listo para enviar. Los parámetros ya están saneados. */
export interface TemplateMessage {
  /** Teléfono del destinatario en E.164 (+584141234567). */
  to: string;
  /** Nombre de la plantilla aprobada en el proveedor. */
  template: string;
  /** Código de idioma de la plantilla (es, es_ES...). */
  language: string;
  /** Parámetros posicionales del cuerpo ({{1}}, {{2}}...). */
  params: readonly string[];
}

export type SendResult =
  | { ok: true; providerMessageId: string }
  | {
      ok: false;
      /** true = reintentar no lo arregla (plantilla inexistente, número inválido, token vencido...). */
      permanent: boolean;
      /** Motivo legible, sin secretos. */
      error: string;
      /** Si el proveedor pidió esperar (límite de envíos), en segundos. */
      retryAfterSeconds?: number;
    };

export interface Notifier {
  /** Nombre del canal para el registro: «whatsapp_cloud». */
  readonly channel: string;
  /** false si faltan credenciales: los envíos esperan a que se configure. */
  isConfigured(): boolean;
  /** Envía un mensaje. Nunca lanza: un fallo es un `SendResult` con ok=false. */
  send(message: TemplateMessage): Promise<SendResult>;
}

/** Token de inyección de Nest para el proveedor activo. */
export const NOTIFIER = Symbol("NOTIFIER");
