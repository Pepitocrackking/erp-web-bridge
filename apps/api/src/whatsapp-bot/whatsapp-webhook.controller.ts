import { createHash, timingSafeEqual } from "node:crypto";
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
} from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { APP_CONFIG, type AppConfig } from "../config";
import { InboundProcessor } from "./inbound-processor.service";
import { DeliveryStatusService } from "./delivery-status";
import { InboundService } from "./inbound.service";
import { verifySignature } from "./signature";
import { extractInboundMessages } from "./webhook-payload";

/** Comparación en tiempo constante de dos textos de cualquier largo (se comparan sus SHA-256). */
function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(
    createHash("sha256").update(a).digest(),
    createHash("sha256").update(b).digest(),
  );
}

interface RawBodyRequest {
  rawBody?: Buffer;
  headers: Record<string, unknown>;
}

/**
 * Webhook de WhatsApp Cloud API (lo llama Meta, no un usuario ni un agente).
 *
 *  - `GET`: el desafío de verificación que Meta lanza al registrar el webhook (`hub.challenge`).
 *  - `POST`: mensajes entrantes. Se comprueba la firma `X-Hub-Signature-256` contra el cuerpo crudo ANTES de
 *    mirar el contenido; se anotan en la cola y se responde 200 enseguida.
 *
 * Sin `WHATSAPP_APP_SECRET` / `WHATSAPP_VERIFY_TOKEN` la ruta no existe (404): un despliegue olvidado no queda
 * abierto. Sin rate limit por IP (Meta llama desde muchas direcciones y en ráfagas): lo protege la firma. No aparece
 * en `/docs`.
 */
@ApiExcludeController()
@SkipThrottle()
@Controller("v1/webhooks/whatsapp")
export class WhatsAppWebhookController {
  private readonly logger = new Logger(WhatsAppWebhookController.name);
  private warnedNoRawBody = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly inbound: InboundService,
    private readonly delivery: DeliveryStatusService,
    private readonly processor: InboundProcessor,
  ) {}

  @Get()
  verify(
    @Query("hub.mode") mode: unknown,
    @Query("hub.verify_token") token: unknown,
    @Query("hub.challenge") challenge: unknown,
    @Res({ passthrough: true }) res: { type(t: string): unknown },
  ): string {
    const expected = this.config.whatsapp.verifyToken;
    if (!expected) throw new NotFoundException();
    if (mode !== "subscribe" || typeof token !== "string" || !sameSecret(token, expected)) {
      throw new ForbiddenException();
    }
    // Meta compara el cuerpo con el desafío tal cual: solo dígitos, como texto plano (nunca HTML).
    if (typeof challenge !== "string" || !/^[0-9A-Za-z_-]{1,200}$/.test(challenge)) {
      throw new ForbiddenException();
    }
    res.type("text/plain");
    return challenge;
  }

  @Post()
  @HttpCode(200)
  async receive(
    @Req() req: RawBodyRequest,
    @Body() body: unknown,
  ): Promise<{ received: number; duplicates: number; ignored: number }> {
    const secret = this.config.whatsapp.appSecret;
    if (!secret) throw new NotFoundException();
    if (!req.rawBody && !this.warnedNoRawBody) {
      this.warnedNoRawBody = true;
      this.logger.error(
        "Falta el cuerpo crudo: la aplicación debe crearse con rawBody: true; se rechazan todos los webhooks.",
      );
    }
    if (!verifySignature(secret, req.rawBody, req.headers["x-hub-signature-256"])) {
      throw new UnauthorizedException();
    }

    const extracted = extractInboundMessages(body);
    if (extracted.malformed) {
      // Firmado pero sin la forma esperada: se confirma igualmente para que Meta no lo reintente sin fin.
      this.logger.warn("Webhook firmado con un cuerpo que no es de WhatsApp Business: se ignora");
      return { received: 0, duplicates: 0, ignored: 0 };
    }
    for (const u of extracted.statusUpdates) {
      if (u.status !== "failed") continue;
      this.logger.warn(
        `WhatsApp no pudo entregar un mensaje: código ${u.code ?? "?"} (${u.title ?? "sin motivo"})`,
      );
    }
    await this.delivery.apply(extracted.statusUpdates);
    const result = await this.inbound.ingest(extracted.messages);
    // Contesta sin esperar al planificador; la respuesta a Meta no depende de ello.
    if (result.accepted > 0) void this.processor.kick();
    return { received: result.accepted, duplicates: result.duplicates, ignored: result.unknown };
  }
}
