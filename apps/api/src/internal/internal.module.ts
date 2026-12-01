import { Module } from "@nestjs/common";
import { AgentModule } from "../agent/agent.module";
import { ExchangeRateModule } from "../exchange-rate/exchange-rate.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { WhatsAppBotModule } from "../whatsapp-bot/whatsapp-bot.module";
import { InternalController } from "./internal.controller";
import { InternalTickGuard } from "./internal-tick.guard";

@Module({
  imports: [AgentModule, ExchangeRateModule, NotificationsModule, WhatsAppBotModule],
  controllers: [InternalController],
  providers: [InternalTickGuard],
})
export class InternalModule {}
