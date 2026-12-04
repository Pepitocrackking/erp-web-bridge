import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
} from "@nestjs/common";
import { ApiQuery } from "@nestjs/swagger";
import {
  publicCatalogQuerySchema,
  publicCatalogSchema,
  publicOrderInputSchema,
  publicOrderResultSchema,
  publicQuoteInputSchema,
  publicQuoteSchema,
  publicStoreListSchema,
  type PublicCatalog,
  type PublicCatalogQuery,
  type PublicOrderParsed,
  type PublicOrderResult,
  type PublicQuote,
  type PublicQuoteInput,
  type PublicStoreList,
} from "@erp-web-bridge/shared-types";
import { ApiEndpoint } from "../common/openapi";
import { RateLimit } from "../common/rate-limit";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { PublicOrderRateLimited } from "./public-order-limiter";
import { PublicOrdersService } from "./public-orders.service";

/** Un slug válido (minúsculas, números y guiones); cualquier otra cosa es «tienda no encontrada», sin más detalle. */
function slugOf(raw: string): string {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(raw)) throw new NotFoundException("Tienda no encontrada");
  return raw;
}

/**
 * Catálogo y pedido sin cuenta (Fase 22). Sin JWT ni clave: lo protegen el apagado por tienda, los límites por IP y un
 * contrato estricto (solo SKU y cantidad; precio, cliente y estado los fija el servidor).
 */
@Controller("v1/public/orgs/:slug")
export class PublicOrdersController {
  constructor(private readonly service: PublicOrdersService) {}

  @Get("catalog")
  @ApiQuery({ name: "q", required: false, schema: { type: "string", maxLength: 80 } })
  @ApiQuery({ name: "category", required: false, schema: { type: "string" } })
  @ApiQuery({ name: "in_stock", required: false, schema: { type: "string", enum: ["1", "true"] } })
  @ApiQuery({ name: "page", required: false, schema: { type: "integer", minimum: 1, default: 1 } })
  @ApiQuery({
    name: "limit",
    required: false,
    schema: { type: "integer", minimum: 1, maximum: 48, default: 24 },
  })
  @ApiEndpoint({
    tag: "public",
    summary: "Catálogo público de una tienda",
    description:
      "Sin autenticación. Productos activos con el precio PÚBLICO de la tienda (USD y Bs), existencias y " +
      "categorías, paginado y con búsqueda. 404 si la tienda no existe o no acepta pedidos públicos.",
    auth: "none",
    response: { status: 200, description: "Una página del catálogo", schema: publicCatalogSchema },
    errors: [400, 404, 429],
  })
  catalog(
    @Param("slug") slug: string,
    @Query(new ZodValidationPipe(publicCatalogQuerySchema)) query: PublicCatalogQuery,
  ): Promise<PublicCatalog> {
    return this.service.catalog(slugOf(slug), query);
  }

  @Post("quote")
  @HttpCode(200)
  @ApiEndpoint({
    tag: "public",
    summary: "Cotizar el carrito sin cuenta",
    description:
      "Sin autenticación. Recibe SKU y cantidad y devuelve el precio público vigente de cada línea y el total en USD y " +
      "Bs; los SKU que ya no existen vienen aparte en `unavailable`. No crea nada.",
    auth: "none",
    body: publicQuoteInputSchema,
    response: { status: 200, description: "Carrito cotizado", schema: publicQuoteSchema },
    errors: [400, 404, 429],
  })
  quote(
    @Param("slug") slug: string,
    @Body(new ZodValidationPipe(publicQuoteInputSchema)) body: PublicQuoteInput,
  ): Promise<PublicQuote> {
    return this.service.quote(slugOf(slug), body.items);
  }

  @Post("orders")
  @HttpCode(201)
  @RateLimit("strict")
  @ApiEndpoint({
    tag: "public",
    summary: "Crear un pedido sin cuenta",
    description:
      "Sin autenticación. La persona se identifica con su cédula o RIF, nombre, apellido y teléfono (siempre los " +
      "cuatro: así la respuesta no delata si el documento es de un cliente del ERP). Si el documento es de un " +
      "cliente activo, el pedido queda a su nombre; si no, en el cliente genérico de la tienda. El precio es el " +
      "público en los dos casos. No valida crédito: se paga en la tienda. Reintentar con la misma " +
      "`idempotencyKey` devuelve el mismo pedido (`duplicate: true`). Nunca devuelve datos del cliente del ERP. " +
      "Límites: por IP, y por cédula, teléfono y tienda por hora (429 con `Retry-After`); el cuerpo no puede pasar de 16 KB. " +
      "`website` es un campo trampa: debe ir vacío.",
    auth: "none",
    body: publicOrderInputSchema,
    response: { status: 201, description: "Pedido recibido", schema: publicOrderResultSchema },
    errors: [400, 404, 422, 429],
  })
  async create(
    @Param("slug") slug: string,
    @Body(new ZodValidationPipe(publicOrderInputSchema)) body: PublicOrderParsed,
    @Res({ passthrough: true }) res: { setHeader(name: string, value: string): unknown },
  ): Promise<PublicOrderResult> {
    try {
      return await this.service.placeOrder(slugOf(slug), body);
    } catch (err) {
      if (err instanceof PublicOrderRateLimited) {
        res.setHeader("Retry-After", String(err.retryAfterSeconds));
      }
      throw err;
    }
  }
}

/**
 * Portada de la plataforma (Fase 25): qué tiendas aceptan pedidos sin cuenta. Sin JWT ni clave; solo nombre, enlace y
 * cantidad de productos de las tiendas que ya tienen pública su página de pedidos.
 */
@Controller("v1/public/stores")
export class PublicStoresController {
  constructor(private readonly service: PublicOrdersService) {}

  @Get()
  @ApiEndpoint({
    tag: "public",
    summary: "Tiendas con pedidos sin cuenta",
    description:
      "Sin autenticación. Las tiendas activas que aceptan pedidos públicos, por nombre, con su `slug` (la página es " +
      "`/pedir/<slug>`), su nombre y cuántos productos activos tienen. Nada más de la tienda ni de sus clientes.",
    auth: "none",
    response: { status: 200, description: "Lista de tiendas", schema: publicStoreListSchema },
    errors: [429],
  })
  list(): Promise<PublicStoreList> {
    return this.service.stores();
  }
}
