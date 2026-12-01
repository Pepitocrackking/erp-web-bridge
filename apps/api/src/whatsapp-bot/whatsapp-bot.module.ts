import { Module } from "@nestjs/common";
import { InboundService } from "./inbound.service";
import { WhatsAppWebhookController } from "./whatsapp-webhook.controller";

/** Bot de pedidos por WhatsApp (Fase 18). 18.1: el webhook entrante y la cola de mensajes. */
@Module({
  controllers: [WhatsAppWebhookController],
  providers: [InboundService],
  exports: [InboundService],
})
export class WhatsAppBotModule {}
