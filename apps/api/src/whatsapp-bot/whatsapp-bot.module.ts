import { Module } from "@nestjs/common";
import { OrdersModule } from "../orders/orders.module";
import { PricingModule } from "../pricing/pricing.module";
import { ContactsService } from "./contacts.service";
import { PgCatalog } from "./conversation/pg-catalog";
import { InboundProcessor } from "./inbound-processor.service";
import { InboundService } from "./inbound.service";
import { WhatsAppWebhookController } from "./whatsapp-webhook.controller";

/**
 * Bot de pedidos por WhatsApp (Fase 18). 18.1: el webhook entrante y la cola de mensajes. 18.2: quién escribe
 * (comprador B2B, consumidor final o desconocido).
 */
@Module({
  imports: [OrdersModule, PricingModule],
  controllers: [WhatsAppWebhookController],
  providers: [InboundService, ContactsService, PgCatalog, InboundProcessor],
  exports: [InboundService, ContactsService, InboundProcessor],
})
export class WhatsAppBotModule {}
