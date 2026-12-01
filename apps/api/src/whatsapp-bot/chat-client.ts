import { Inject, Injectable } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config";
import { interpretCloudResponse } from "../notifications/whatsapp-cloud.notifier";
import type { SendResult } from "../notifications/notifier";
import { freeformPayload, templatePayload } from "./cloud-payload";
import type { Out } from "./conversation/out";

/**
 * Puerto del chat: lo único que el enviador sabe de WhatsApp. Las pruebas ponen uno falso; en producción es
 * {@link CloudChatClient}. Nunca lanza: un fallo es un `SendResult` con ok=false.
 */
export interface ChatClient {
  /** false si faltan credenciales: lo pendiente espera. */
  isConfigured(): boolean;
  sendFreeform(input: { phoneNumberId: string; to: string; out: Out }): Promise<SendResult>;
  sendTemplate(input: {
    phoneNumberId: string;
    to: string;
    name: string;
    language: string;
    params: readonly string[];
  }): Promise<SendResult>;
}

export const CHAT_CLIENT = Symbol("CHAT_CLIENT");

/** Cliente de la Cloud API de Meta. El token es el de la plataforma (`WHATSAPP_ACCESS_TOKEN`); el número emisor, el de cada tienda. */
@Injectable()
export class CloudChatClient implements ChatClient {
  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  isConfigured(): boolean {
    return Boolean(this.config.whatsapp.accessToken);
  }

  sendFreeform(input: { phoneNumberId: string; to: string; out: Out }): Promise<SendResult> {
    return this.post(input.phoneNumberId, freeformPayload(input.to, input.out));
  }

  sendTemplate(input: {
    phoneNumberId: string;
    to: string;
    name: string;
    language: string;
    params: readonly string[];
  }): Promise<SendResult> {
    return this.post(
      input.phoneNumberId,
      templatePayload(input.to, {
        name: input.name,
        language: input.language,
        params: input.params,
      }),
    );
  }

  private async post(phoneNumberId: string, body: Record<string, unknown>): Promise<SendResult> {
    const c = this.config.whatsapp;
    if (!c.accessToken) {
      return {
        ok: false,
        permanent: false,
        error: "WhatsApp no está configurado en la API (faltan credenciales)",
      };
    }
    let res: Response;
    try {
      res = await fetch(
        `${c.baseUrl.replace(/\/$/, "")}/${encodeURIComponent(phoneNumberId)}/messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${c.accessToken}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(c.timeoutMs),
        },
      );
    } catch (err) {
      // El token va en una cabecera: el mensaje del error no lo incluye.
      return {
        ok: false,
        permanent: false,
        error: `No se pudo contactar a WhatsApp: ${(err as Error).message}`,
      };
    }
    return interpretCloudResponse(res);
  }
}
