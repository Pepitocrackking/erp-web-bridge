import { Module } from "@nestjs/common";
import { OrdersModule } from "../orders/orders.module";
import { PricingModule } from "../pricing/pricing.module";
import { CHAT_CLIENT, CloudChatClient } from "./chat-client";
import { ContactsService } from "./contacts.service";
import { PgCatalog } from "./conversation/pg-catalog";
import { InboundProcessor } from "./inbound-processor.service";
import { InboundService } from "./inbound.service";
import { OutboundSender } from "./outbound-sender.service";
import { WhatsAppWebhookController } from "./whatsapp-webhook.controller";

/**
 * Bot de pedidos por WhatsApp (Fase 18). 18.1: el webhook entrante y la cola de mensajes. 18.2: quién escribe
 * (comprador B2B, consumidor final o desconocido). 18.4: envío de las respuestas por la Cloud API.
 */
@Module({
  imports: [OrdersModule, PricingModule],
  controllers: [WhatsAppWebhookController],
  providers: [
    InboundService,
    ContactsService,
    PgCatalog,
    InboundProcessor,
    OutboundSender,
    { provide: CHAT_CLIENT, useClass: CloudChatClient },
  ],
  exports: [InboundService, ContactsService, InboundProcessor, OutboundSender],
})
export class WhatsAppBotModule {}
