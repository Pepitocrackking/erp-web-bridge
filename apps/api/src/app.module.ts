import { Module } from "@nestjs/common";
import { APP_GUARD, Reflector } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { AgentModule } from "./agent/agent.module";
import { AuthModule } from "./auth/auth.module";
import { ClientIpThrottlerGuard } from "./common/client-ip-throttler.guard";
import { limitFor } from "./common/rate-limit";
import { APP_CONFIG, type AppConfig } from "./config";
import { PostgresThrottlerStorage } from "./common/postgres-throttler.storage";
import { DatabaseModule, DatabaseService } from "./database/database.module";
import { ExchangeRateModule } from "./exchange-rate/exchange-rate.module";
import { HealthController } from "./health.controller";
import { InternalModule } from "./internal/internal.module";
import { NotificationsModule } from "./notifications/notifications.module";
import { OrdersModule } from "./orders/orders.module";
import { PublicOrdersModule } from "./public-orders/public-orders.module";
import { SyncModule } from "./sync/sync.module";
import { WhatsAppBotModule } from "./whatsapp-bot/whatsapp-bot.module";

@Module({
  imports: [
    DatabaseModule,
    // Rate limit por IP y por ruta. El guard es global y corre antes que los de autenticación,
    // así que también frena los intentos con credenciales falsas. El límite de cada ruta sale de
    // su grupo (`@RateLimit`) y de la configuración.
    ThrottlerModule.forRootAsync({
      inject: [APP_CONFIG, DatabaseService],
      useFactory: (config: AppConfig, db: DatabaseService) => {
        const reflector = new Reflector();
        return {
          // En memoria (por defecto) o en Postgres, compartido entre instancias (RATE_LIMIT_STORE).
          storage:
            config.rateLimit.store === "postgres"
              ? new PostgresThrottlerStorage(db.pool)
              : undefined,
          errorMessage: "Demasiadas solicitudes. Reintenta más tarde.",
          throttlers: [
            {
              name: "default",
              ttl: config.rateLimit.windowSeconds * 1000,
              limit: (context) => limitFor(reflector, config.rateLimit, context),
            },
          ],
        };
      },
    }),
    AuthModule,
    SyncModule,
    AgentModule,
    ExchangeRateModule,
    OrdersModule,
    PublicOrdersModule,
    NotificationsModule,
    WhatsAppBotModule,
    InternalModule,
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: ClientIpThrottlerGuard }],
})
export class AppModule {}
