import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { PricingModule } from "../pricing/pricing.module";
import { AgentOrdersController, OrdersController } from "./orders.controller";
import { OrdersService } from "./orders.service";
import { StaffOrdersController } from "./staff-orders.controller";
import { StaffOrdersService } from "./staff-orders.service";

@Module({
  imports: [AuthModule, PricingModule],
  controllers: [OrdersController, AgentOrdersController, StaffOrdersController],
  providers: [OrdersService, StaffOrdersService],
  exports: [OrdersService],
})
export class OrdersModule {}
