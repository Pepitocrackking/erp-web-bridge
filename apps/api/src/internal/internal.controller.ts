import { Controller, HttpCode, Post, UseGuards } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { SkipThrottle } from "@nestjs/throttler";
import { AgentAlertsService } from "../agent/agent-alerts.service";
import { RateAutoService } from "../exchange-rate/rate-auto.service";
import { NotificationsService, type TickResult } from "../notifications/notifications.service";
import { InboundProcessor, type ProcessResult } from "../whatsapp-bot/inbound-processor.service";
import type { SendPassResult } from "../whatsapp-bot/outbound-sender.service";
import { InternalTickGuard } from "./internal-tick.guard";

/**
 * Pasadas periódicas que en Docker y en local hace un `setInterval` y en una función sin servidor las
 * dispara un planificador externo (`pg_cron` + `pg_net`). Cada una es idempotente y segura ante
 * ejecuciones solapadas: reclama sus filas con un UPDATE atómico o `FOR UPDATE SKIP LOCKED`, de modo
 * que dos disparos a la vez, o el temporizador y el planificador juntos, no duplican trabajo ni avisos.
 *
 * Sin rate limit por IP (lo llama el planificador cada pocos segundos): lo protege el secreto.
 * No aparece en `/docs`.
 */
@ApiExcludeController()
@SkipThrottle()
@UseGuards(InternalTickGuard)
@Controller("v1/internal/tick")
export class InternalController {
  constructor(
    private readonly rate: RateAutoService,
    private readonly alerts: AgentAlertsService,
    private readonly notifications: NotificationsService,
    private readonly bot: InboundProcessor,
  ) {}

  /** Tasa automática: revisa las organizaciones a las que les toca. */
  @Post("rate")
  @HttpCode(200)
  tickRate(): Promise<{ processed: number }> {
    return this.rate.runDue();
  }

  /** Aviso por webhook de agente sin conexión (no hace nada sin `NOTIFY_WEBHOOK_URL`). */
  @Post("alerts")
  @HttpCode(200)
  tickAlerts(): Promise<{ offline: number; online: number }> {
    return this.alerts.check();
  }

  /** Bot de pedidos: contesta los mensajes entrantes pendientes de cada conversación y envía lo que quedó en cola. */
  @Post("whatsapp")
  @HttpCode(200)
  tickWhatsapp(): Promise<ProcessResult & { outbound: SendPassResult }> {
    return this.bot.tick();
  }

  /** Avisos por WhatsApp: detecta caídas, convierte eventos en mensajes y envía lo pendiente. */
  @Post("notifications")
  @HttpCode(200)
  tickNotifications(): Promise<TickResult> {
    return this.notifications.run();
  }
}
