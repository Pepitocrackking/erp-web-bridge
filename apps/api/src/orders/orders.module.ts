import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { PricingModule } from "../pricing/pricing.module";
import { AgentOrdersController, OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";

@Module({
  imports: [AuthModule, PricingModule],
  controllers: [OrdersController, AgentOrdersController],
  providers: [OrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
