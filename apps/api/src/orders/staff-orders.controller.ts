import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiQuery } from "@nestjs/swagger";
import {
  publicQuoteSchema,
  staffCustomerResultsSchema,
  staffCustomerSearchSchema,
  staffOrderInputSchema,
  staffOrderResultSchema,
  staffQuoteInputSchema,
  type PublicQuote,
  type StaffCustomer,
  type StaffOrderInput,
  type StaffOrderResult,
  type StaffQuoteInput,
} from "@erp-web-bridge/shared-types";
import { CurrentUser, JwtGuard, type UserContext } from "../auth/auth.guards";
import { ApiEndpoint } from "../common/openapi";
import { RateLimit } from "../common/rate-limit";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { StaffOrdersService } from "./staff-orders.service";

/** Respaldo del pedido público: el personal hace el pedido a nombre de un cliente (Fase 22.4). */
@Controller("v1/orgs/:orgId/staff-orders")
@UseGuards(JwtGuard)
export class StaffOrdersController {
  constructor(private readonly service: StaffOrdersService) {}

  @Get("customers")
  @ApiQuery({ name: "q", required: true, schema: { type: "string", minLength: 2, maxLength: 80 } })
  @ApiEndpoint({
    tag: "staff-orders",
    summary: "Buscar un cliente por cédula o RIF, razón social o código",
    description: "Solo el personal (owner, admin o staff). Hasta 10 clientes activos.",
    auth: "user",
    response: {
      status: 200,
      description: "Clientes encontrados",
      schema: staffCustomerResultsSchema,
    },
    errors: [400, 403, 404],
  })
  async customers(
    @Param("orgId", new ParseUUIDPipe()) orgId: string,
    @CurrentUser() user: UserContext,
    @Query(new ZodValidationPipe(staffCustomerSearchSchema)) query: { q: string },
  ): Promise<{ customers: StaffCustomer[] }> {
    return { customers: await this.service.searchCustomers(orgId, user.userId, query.q) };
  }

  @Post("quote")
  @HttpCode(200)
  @ApiEndpoint({
    tag: "staff-orders",
    summary: "Cotizar un pedido a nombre de un cliente",
    description:
      "Precios con la lista del cliente y total en USD y Bs; los SKU que no existen vienen en `unavailable`. No crea nada.",
    auth: "user",
    body: staffQuoteInputSchema,
    response: { status: 200, description: "Pedido cotizado", schema: publicQuoteSchema },
    errors: [400, 403, 404],
  })
  quote(
    @Param("orgId", new ParseUUIDPipe()) orgId: string,
    @CurrentUser() user: UserContext,
    @Body(new ZodValidationPipe(staffQuoteInputSchema)) body: StaffQuoteInput,
  ): Promise<PublicQuote> {
    return this.service.quote(orgId, user.userId, body);
  }

  @Post()
  @HttpCode(201)
  @RateLimit("strict")
  @ApiEndpoint({
    tag: "staff-orders",
    summary: "Crear un pedido a nombre de un cliente",
    description:
      "Solo el personal. El pedido queda a nombre del cliente con SU lista de precios, sin validar crédito, como borrador " +
      "hacia el ERP, y anota quién lo tomó. Reintentar con la misma `idempotencyKey` devuelve el mismo pedido.",
    auth: "user",
    body: staffOrderInputSchema,
    response: { status: 201, description: "Pedido creado", schema: staffOrderResultSchema },
    errors: [400, 403, 404, 422],
  })
  create(
    @Param("orgId", new ParseUUIDPipe()) orgId: string,
    @CurrentUser() user: UserContext,
    @Body(new ZodValidationPipe(staffOrderInputSchema)) body: StaffOrderInput,
  ): Promise<StaffOrderResult> {
    return this.service.place(orgId, user.userId, body);
  }
}
