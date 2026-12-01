import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  conversationListSchema,
  conversationModeResultSchema,
  conversationThreadSchema,
  phoneDigitsSchema,
  staffMessageInputSchema,
  staffMessageResultSchema,
  type ConversationList,
  type ConversationModeResult,
  type ConversationThread,
  type StaffMessageInput,
  type StaffMessageResult,
} from "@erp-web-bridge/shared-types";
import { CurrentUser, JwtGuard, type UserContext } from "../auth/auth.guards";
import { ApiEndpoint } from "../common/openapi";
import { RateLimit } from "../common/rate-limit";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { ConversationsService } from "./conversations.service";

const phonePipe = new ZodValidationPipe(phoneDigitsSchema);

/** Panel de conversaciones del bot de WhatsApp. Solo el personal (owner, admin o staff). El teléfono va sin «+». */
@Controller("v1/orgs/:orgId/whatsapp/conversations")
@UseGuards(JwtGuard)
export class ConversationsController {
  constructor(private readonly conversations: ConversationsService) {}

  @Get()
  @ApiEndpoint({
    tag: "whatsapp-bot",
    summary: "Conversaciones del bot de WhatsApp",
    description:
      "Las atendidas por una persona primero, luego por recencia (hasta 100). Un no miembro recibe 404 y un comprador 403.",
    auth: "user",
    response: { status: 200, description: "Conversaciones", schema: conversationListSchema },
    errors: [400, 403, 404],
  })
  list(
    @Param("orgId", new ParseUUIDPipe()) orgId: string,
    @CurrentUser() user: UserContext,
  ): Promise<ConversationList> {
    return this.conversations.list(orgId, user.userId);
  }

  @Get(":phone")
  @ApiEndpoint({
    tag: "whatsapp-bot",
    summary: "Hilo de una conversación",
    description:
      "Los últimos 60 mensajes (del cliente, del bot y de la tienda) en orden cronológico.",
    auth: "user",
    response: {
      status: 200,
      description: "Conversación y mensajes",
      schema: conversationThreadSchema,
    },
    errors: [400, 403, 404],
  })
  thread(
    @Param("orgId", new ParseUUIDPipe()) orgId: string,
    @Param("phone", phonePipe) phone: string,
    @CurrentUser() user: UserContext,
  ): Promise<ConversationThread> {
    return this.conversations.thread(orgId, user.userId, phone);
  }

  @Post(":phone/take")
  @HttpCode(200)
  @RateLimit("strict")
  @ApiEndpoint({
    tag: "whatsapp-bot",
    summary: "Tomar el control de una conversación",
    description:
      "El bot deja de contestar a ese teléfono y una persona de la tienda atiende. Idempotente: si ya estaba en manos de una persona, changed=false.",
    auth: "user",
    response: { status: 200, description: "Modo resultante", schema: conversationModeResultSchema },
    errors: [400, 403, 404],
  })
  take(
    @Param("orgId", new ParseUUIDPipe()) orgId: string,
    @Param("phone", phonePipe) phone: string,
    @CurrentUser() user: UserContext,
  ): Promise<ConversationModeResult> {
    return this.conversations.take(orgId, user.userId, phone);
  }

  @Post(":phone/release")
  @HttpCode(200)
  @RateLimit("strict")
  @ApiEndpoint({
    tag: "whatsapp-bot",
    summary: "Devolver la conversación al bot",
    description:
      "El bot vuelve a contestar y la conversación arranca desde el menú, sin el pedido a medias. Idempotente.",
    auth: "user",
    response: { status: 200, description: "Modo resultante", schema: conversationModeResultSchema },
    errors: [400, 403, 404],
  })
  release(
    @Param("orgId", new ParseUUIDPipe()) orgId: string,
    @Param("phone", phonePipe) phone: string,
    @CurrentUser() user: UserContext,
  ): Promise<ConversationModeResult> {
    return this.conversations.release(orgId, user.userId, phone);
  }

  @Post(":phone/messages")
  @HttpCode(201)
  @RateLimit("strict")
  @ApiEndpoint({
    tag: "whatsapp-bot",
    summary: "Escribir al cliente como persona de la tienda",
    description:
      "Exige haber tomado el control (409 si no). Con la ventana de 24 h abierta llega el texto; si cerró, solo sale " +
      "la plantilla de reapertura y el texto NO se entrega (deliveredAs=template).",
    auth: "user",
    body: staffMessageInputSchema,
    response: { status: 201, description: "Mensaje en cola", schema: staffMessageResultSchema },
    errors: [400, 403, 404, 409],
  })
  send(
    @Param("orgId", new ParseUUIDPipe()) orgId: string,
    @Param("phone", phonePipe) phone: string,
    @Body(new ZodValidationPipe(staffMessageInputSchema)) body: StaffMessageInput,
    @CurrentUser() user: UserContext,
  ): Promise<StaffMessageResult> {
    return this.conversations.send(orgId, user.userId, phone, body.text);
  }
}
