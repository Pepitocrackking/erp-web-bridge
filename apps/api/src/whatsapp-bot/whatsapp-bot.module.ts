import { Module } from "@nestjs/common";
import { ContactsService } from "./contacts.service";
import { InboundService } from "./inbound.service";
import { WhatsAppWebhookController } from "./whatsapp-webhook.controller";

/**
 * Bot de pedidos por WhatsApp (Fase 18). 18.1: el webhook entrante y la cola de mensajes. 18.2: quién escribe
 * (comprador B2B, consumidor final o desconocido).
 */
@Module({
  controllers: [WhatsAppWebhookController],
  providers: [InboundService, ContactsService],
  exports: [InboundService, ContactsService],
})
export class WhatsAppBotModule {}
