import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { NotificationsController } from "./notifications.controller";
import { NotificationsService } from "./notifications.service";
import { NOTIFIER } from "./notifier";
import { WhatsAppCloudNotifier } from "./whatsapp-cloud.notifier";

@Module({
  imports: [AuthModule],
  controllers: [NotificationsController],
  providers: [
    WhatsAppCloudNotifier,
    // Otro canal (correo, SMS) se enchufa aquí implementando `Notifier`; nada más cambia.
    { provide: NOTIFIER, useExisting: WhatsAppCloudNotifier },
    NotificationsService,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
