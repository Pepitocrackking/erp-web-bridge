import type { CartLine, Context, Conversation, StateName } from "./types";

const STATES: readonly StateName[] = [
  "menu",
  "categories",
  "products",
  "search_prompt",
  "qty",
  "qty_text",
  "cart",
  "remove",
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function sanitizeCart(raw: unknown): CartLine[] {
  if (!Array.isArray(raw)) return [];
  const cart: CartLine[] = [];
  for (const l of raw) {
    if (!isRecord(l)) continue;
    const { sku, name, quantity } = l;
    if (typeof sku !== "string" || sku === "" || typeof quantity !== "number") continue;
    if (!Number.isInteger(quantity) || quantity < 1) continue;
    cart.push({ sku, name: typeof name === "string" ? name : sku, quantity });
  }
  return cart;
}

/**
 * Lee la fila de `whatsapp_conversations` con desconfianza: lo guardado antes de un cambio de código, o editado a mano,
 * no debe tumbar al motor. Lo que no se reconoce vuelve al menú con el pedido que se pueda rescatar.
 */
export function loadConversation(row: {
  state: string;
  context: unknown;
  mode: string;
  misses: number;
}): Conversation {
  const ctx = isRecord(row.context) ? row.context : {};
  const context: Context = { cart: sanitizeCart(ctx.cart) };
  for (const key of ["category", "query", "sku", "productName"] as const) {
    if (typeof ctx[key] === "string") context[key] = ctx[key] as string;
  }
  if (typeof ctx.offset === "number" && Number.isInteger(ctx.offset) && ctx.offset >= 0) {
    context.offset = ctx.offset;
  }
  const state = (STATES as readonly string[]).includes(row.state)
    ? (row.state as StateName)
    : "menu";
  return {
    state,
    context,
    mode: row.mode === "human" ? "human" : "bot",
    misses: Number.isInteger(row.misses) && row.misses > 0 ? row.misses : 0,
  };
}
