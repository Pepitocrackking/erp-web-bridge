import { Module } from "@nestjs/common";
import { OrdersModule } from "../orders/orders.module";
import { PricingModule } from "../pricing/pricing.module";
import { PublicOrderLimiter } from "./public-order-limiter";
import { PublicOrdersController, PublicStoresController } from "./public-orders.controller";
import { PublicOrdersService } from "./public-orders.service";

/** Pedidos sin cuenta, por cédula o RIF (Fase 22). */
@Module({
  imports: [OrdersModule, PricingModule],
  controllers: [PublicOrdersController, PublicStoresController],
  providers: [PublicOrdersService, PublicOrderLimiter],
})
export class PublicOrdersModule {}
