import { Inject, Injectable } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config";
import type { Notifier, SendResult, TemplateMessage } from "./notifier";

/**
 * Códigos de error de la Cloud API que NO se arreglan reintentando (lista no exhaustiva: cualquier 4xx que no sea
 * de límite de envíos se trata igual).
 * https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
 */
const RATE_LIMIT_CODES = new Set([4, 80007, 130429, 131048, 131056]);
const TRANSIENT_CODES = new Set([1, 2, 131000]); // fallos internos del proveedor

/** Traduce la respuesta HTTP de la Cloud API a un {@link SendResult} (la usan los avisos y el chat del bot). */
export async function interpretCloudResponse(res: Response): Promise<SendResult> {
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    /* cuerpo vacío o no JSON: se juzga por el estado HTTP */
  }
  if (res.ok) {
    const id = (json as { messages?: { id?: unknown }[] } | null)?.messages?.[0]?.id;
    if (typeof id === "string" && id !== "") return { ok: true, providerMessageId: id };
    return { ok: false, permanent: false, error: "WhatsApp respondió 2xx sin el id del mensaje" };
  }
  const err = (
    json as {
      error?: { code?: unknown; message?: unknown; error_data?: { details?: unknown } };
    } | null
  )?.error;
  const code = typeof err?.code === "number" ? err.code : undefined;
  const detail =
    (typeof err?.error_data?.details === "string" && err.error_data.details) ||
    (typeof err?.message === "string" && err.message) ||
    "sin detalle";
  const error = `WhatsApp respondió ${res.status}${code === undefined ? "" : ` (código ${code})`}: ${String(detail).slice(0, 300)}`;
  const retryAfter = Number(res.headers.get("retry-after"));
  const rateLimited = res.status === 429 || (code !== undefined && RATE_LIMIT_CODES.has(code));
  const transient =
    res.status >= 500 || res.status === 408 || (code !== undefined && TRANSIENT_CODES.has(code));
  if (rateLimited || transient) {
    return {
      ok: false,
      permanent: false,
      error,
      ...(rateLimited && Number.isFinite(retryAfter) && retryAfter > 0
        ? { retryAfterSeconds: retryAfter }
        : {}),
    };
  }
  // 4xx restante: token vencido (401, código 190), plantilla inexistente (132001), número inválido (131026)...
  return { ok: false, permanent: true, error };
}

/** Proveedor de WhatsApp Cloud API: un POST a `{base}/{phone_number_id}/messages` con una plantilla. */
@Injectable()
export class WhatsAppCloudNotifier implements Notifier {
  readonly channel = "whatsapp_cloud";

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  isConfigured(): boolean {
    const c = this.config.whatsapp;
    return Boolean(c.phoneNumberId && c.accessToken);
  }

  async send(message: TemplateMessage): Promise<SendResult> {
    const c = this.config.whatsapp;
    if (!c.phoneNumberId || !c.accessToken) {
      return {
        ok: false,
        permanent: false,
        error: "WhatsApp no está configurado en la API (faltan credenciales)",
      };
    }
    const body = {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      // La Cloud API quiere el número solo con dígitos.
      to: message.to.replace(/^\+/, ""),
      type: "template",
      template: {
        name: message.template,
        language: { code: message.language },
        components:
          message.params.length === 0
            ? []
            : [
                {
                  type: "body",
                  parameters: message.params.map((text) => ({ type: "text", text })),
                },
              ],
      },
    };
    let res: Response;
    try {
      res = await fetch(
        `${c.baseUrl.replace(/\/$/, "")}/${encodeURIComponent(c.phoneNumberId)}/messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${c.accessToken}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(c.timeoutMs),
        },
      );
    } catch (err) {
      // Red caída, DNS, tiempo agotado: transitorio. El mensaje del error no lleva el token (va en una cabecera).
      return {
        ok: false,
        permanent: false,
        error: `No se pudo contactar a WhatsApp: ${(err as Error).message}`,
      };
    }
    return interpretCloudResponse(res);
  }
}
