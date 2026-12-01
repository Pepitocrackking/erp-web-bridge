import type { Out } from "./out";

/** Paso de la conversación. Todo lo que hace falta para seguir vive en `Context`, que se guarda en la base. */
export type StateName =
  "menu" | "categories" | "products" | "search_prompt" | "qty" | "qty_text" | "cart" | "remove";

/** Una línea del pedido en curso: SKU y cantidad. NUNCA un precio (lo decide la API al cotizar y al confirmar). */
export interface CartLine {
  sku: string;
  /** Solo para mostrarlo; el nombre real lo vuelve a leer la API en cada cotización. */
  name: string;
  quantity: number;
}

export interface Context {
  cart: CartLine[];
  /** Categoría o búsqueda que se está viendo, y por dónde va la paginación. */
  category?: string;
  query?: string;
  offset?: number;
  /** Producto elegido, esperando la cantidad. */
  sku?: string;
  productName?: string;
}

export interface Conversation {
  state: StateName;
  context: Context;
  mode: "bot" | "human";
  /** Mensajes seguidos que el bot no entendió. */
  misses: number;
}

export type HandoffReason = "requested" | "misses" | "credit";

/** Lo que dijo la persona: texto libre, una opción tocada (botón o lista) u otra cosa (foto, audio, ubicación…). */
export type Incoming =
  { type: "text"; text: string } | { type: "reply"; id: string } | { type: "other" };

/** Quién pide y a qué tienda. El `customerId` ya viene verificado por el vínculo teléfono → cliente (18.2). */
export interface Who {
  orgId: string;
  customerId: string;
  /** customer: comprador B2B con crédito. consumer: consumidor final sin crédito, paga en la tienda. */
  kind: "customer" | "consumer";
  name: string;
  phone: string;
  store: { name: string; slug: string };
}

export interface ProductView {
  sku: string;
  name: string;
  /** Precio unitario para ESTE cliente (su lista y tramo), calculado por la API. */
  unitPriceUsd: number;
  stock: number;
}

export interface QuotedLine {
  sku: string;
  name: string;
  quantity: number;
  unitPriceUsd: number;
  lineTotalUsd: number;
}

export interface Quote {
  lines: QuotedLine[];
  totalUsd: number;
  rateBs: number;
  /** SKU que ya no existen o están inactivos. */
  unavailable: string[];
}

export type PlaceResult =
  | { ok: true; reference: string; totalUsd: number; rateBs: number }
  | { ok: false; code: "credit_limit_exceeded"; availableUsd: number; totalUsd: number }
  | { ok: false; code: "unavailable"; skus: string[] };

export interface OrderSummary {
  reference: string;
  status: string;
  totalUsd: number;
  createdAt: Date;
}

/**
 * Lo que el motor necesita de la tienda. El motor no habla con la base: así se prueba entero con un catálogo falso, y
 * la regla de oro (el precio, el total y el crédito los decide la API) queda en UNA implementación, no repartida.
 */
export interface CatalogPort {
  categories(who: Who): Promise<Array<{ name: string; count: number }>>;
  /** Productos activos de una categoría o que coinciden con `query`, con su precio para este cliente. */
  products(
    who: Who,
    filter: { category?: string; query?: string; offset: number; limit: number },
  ): Promise<{ items: ProductView[]; total: number; rateBs: number }>;
  product(who: Who, sku: string): Promise<{ product: ProductView; rateBs: number } | null>;
  quote(who: Who, lines: Array<{ sku: string; quantity: number }>): Promise<Quote>;
  /** Crea el pedido. `idempotencyKey` hace que un reintento devuelva el mismo pedido. */
  place(
    who: Who,
    lines: Array<{ sku: string; quantity: number }>,
    idempotencyKey: string,
  ): Promise<PlaceResult>;
  recentOrders(who: Who, limit: number): Promise<OrderSummary[]>;
}

export interface EngineInput {
  conversation: Conversation;
  incoming: Incoming;
  who: Who;
  /** Id del mensaje entrante (WhatsApp): clave de idempotencia al crear el pedido. */
  messageId: string;
}

export interface EngineOutput {
  conversation: Conversation;
  out: Out[];
  handoff?: HandoffReason;
  /** Referencia del pedido creado en este paso, si se creó uno. */
  orderReference?: string;
}
