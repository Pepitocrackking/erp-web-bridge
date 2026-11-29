import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from "@nestjs/common";
import {
  notificationProviderStatusSchema,
  type NotificationProviderStatus,
} from "@erp-web-bridge/shared-types";
import { CurrentUser, JwtGuard, type UserContext } from "../auth/auth.guards";
import { ApiEndpoint } from "../common/openapi";
import { DatabaseService } from "../database/database.module";
import { NotificationsService } from "./notifications.service";

/**
 * Los ajustes, las plantillas, los destinatarios y el registro de envíos los lee y escribe el panel directamente por
 * PostgREST con RLS (igual que los precios): la API solo aporta lo que no está en la base, el estado del proveedor.
 */
@Controller("v1/orgs/:orgId/notifications")
@UseGuards(JwtGuard)
export class NotificationsController {
  constructor(
    private readonly db: DatabaseService,
    private readonly service: NotificationsService,
  ) {}

  @Get("status")
  @ApiEndpoint({
    tag: "notifications",
    summary: "Estado del proveedor de avisos por WhatsApp",
    description:
      "Dice si la API tiene credenciales de WhatsApp y a qué servidor envía. Solo el personal de la organización; " +
      "un no miembro recibe 404. Nunca devuelve el token.",
    auth: "user",
    response: {
      status: 200,
      description: "Estado del proveedor",
      schema: notificationProviderStatusSchema,
    },
    errors: [400, 404],
  })
  async status(
    @Param("orgId", new ParseUUIDPipe()) orgId: string,
    @CurrentUser() user: UserContext,
  ): Promise<NotificationProviderStatus> {
    const staff = await this.db.withUser(user.userId, async (client) => {
      const res = await client.query<{ ok: boolean }>(
        `SELECT private.is_org_staff($1::uuid) AS ok`,
        [orgId],
      );
      return res.rows[0]?.ok === true;
    });
    if (!staff) throw new NotFoundException("Organización no encontrada");
    return this.service.providerStatus();
  }
}
