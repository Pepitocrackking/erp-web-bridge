import {
  ORDER_MAX_LINES,
  ORDER_MAX_QUANTITY,
  formatBs,
  formatUsd,
  usdToBs,
} from "@erp-web-bridge/shared-types";
import { buttons, clip, list, text, type Out } from "./out";
import type {
  CatalogPort,
  Conversation,
  EngineInput,
  EngineOutput,
  HandoffReason,
  OrderSummary,
  Who,
} from "./types";

const PAGE = 8; // productos por pantalla (+ «ver más» + «volver» = 10 filas)
const CATEGORY_PAGE = 9; // categorías por pantalla (+ «ver más» = 10 filas)
const QTY_CHOICES = [1, 2, 3, 5, 10, 12, 24];
const MAX_SUMMARY_LINES = 12;
const MAX_ID = 200;

/** Id de una fila a partir de un dato del ERP: si no cabe en los 200 caracteres de WhatsApp, esa fila no se ofrece. */
function rowId(prefix: string, value: string): string | null {
  const id = `${prefix}:${value}`;
  return id.length <= MAX_ID ? id : null;
}
const MISSES_BEFORE_HANDOFF = 2;

/** Minúsculas, sin tildes ni signos sueltos: «¡Hola!» y «hola» son lo mismo. */
export function normalize(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

const GREETINGS = new Set([
  "hola",
  "holaa",
  "buenas",
  "buenos dias",
  "buen dia",
  "buenas tardes",
  "buenas noches",
  "hi",
  "menu",
  "inicio",
  "empezar",
  "start",
]);

const STATUS_LABEL: Record<string, string> = {
  pending_sync: "Recibido",
  synced_to_erp: "En la tienda",
  approved: "Aprobado",
  rejected: "Rechazado",
  cancelled: "Cancelado",
  error: "La tienda lo está revisando",
};

function asksForHuman(t: string): boolean {
  // Una sola palabra: «agente» y «persona» solos son un pedido; «ayuda» no (puede ser «ayuda con el pedido»).
  if (t === "persona" || t === "agente") return true;
  if (t.split(" ").length > 6) return false;
  return (
    /\b(asesor|asesora|humano|operador|operadora)\b/.test(t) ||
    /\b(hablar|comunicarme|comunicar|pasame|pasar) con (una |un |otra )?(persona|alguien|agente|encargado)\b/.test(
      t,
    ) ||
    /\b(una|otra) persona\b/.test(t)
  );
}

function parseQuantity(raw: string): number | "too_big" | null {
  const m = /^(\d{1,9})\s*(u|und|unid|unidad|unidades)?$/.exec(normalize(raw));
  if (!m) return null;
  const n = Number(m[1]);
  if (n < 1) return null;
  return n > ORDER_MAX_QUANTITY ? "too_big" : n;
}

function money(usd: number, rateBs: number): string {
  return `${formatUsd(usd)} (${formatBs(usdToBs(usd, rateBs))})`;
}

/**
 * Motor de conversación del bot: una máquina de estados de PREGUNTAS CERRADAS. Casi todo se hace tocando botones y
 * listas (categorías → producto → cantidad → resumen → confirmar); escribir es opcional (buscar un producto, una
 * cantidad). Está pensado para gente que sabe poco de tecnología: una sola cosa por mensaje, siempre una salida
 * («asesor», «menú») y nunca un callejón sin salida.
 *
 * El motor NO guarda ni decide precios: solo SKU y cantidades. El precio, el total y el crédito salen del
 * `CatalogPort` (la API) cada vez que se muestran y al confirmar.
 *
 * Es una función de (conversación, mensaje) → (conversación, respuestas): no toca la base, así que se prueba entero
 * con un catálogo falso y es seguro repetirla (la idempotencia del pedido la da la clave que recibe `place`).
 */
export class ConversationEngine {
  constructor(private readonly catalog: CatalogPort) {}

  async handle(input: EngineInput): Promise<EngineOutput> {
    const conv: Conversation = {
      state: input.conversation.state,
      mode: input.conversation.mode,
      misses: input.conversation.misses,
      context: { ...input.conversation.context, cart: [...input.conversation.context.cart] },
    };
    const { who, incoming } = input;

    // Con una persona de la tienda al mando, el bot calla.
    if (conv.mode === "human") return { conversation: conv, out: [] };

    // ---- Salidas que valen en cualquier paso -------------------------------------------------------------------
    const t = incoming.type === "text" ? normalize(incoming.text) : "";
    if ((incoming.type === "reply" && incoming.id === "human") || (t && asksForHuman(t))) {
      return this.handoff(conv, who, "requested");
    }
    if ((incoming.type === "reply" && incoming.id === "menu") || GREETINGS.has(t)) {
      return this.ok(conv, this.menu(conv, who, true));
    }
    if (t === "cancelar" || t === "cancela" || t === "cancelar pedido") {
      const had = conv.context.cart.length > 0;
      conv.context = { cart: [] };
      return this.ok(conv, [
        ...(had ? [text("Listo, cancelé tu pedido 👍")] : []),
        ...this.menu(conv, who, false),
      ]);
    }

    if (incoming.type === "reply") return this.onReply(conv, who, incoming.id, input.messageId);
    if (incoming.type === "text") return this.onText(conv, who, incoming.text, t);
    return this.miss(conv, who, "Por ahora solo entiendo texto y botones 🙂");
  }

  // ---- Qué hacer con una opción tocada ---------------------------------------------------------------------------

  private async onReply(
    conv: Conversation,
    who: Who,
    id: string,
    messageId: string,
  ): Promise<EngineOutput> {
    const sep = id.indexOf(":");
    const kind = sep === -1 ? id : id.slice(0, sep);
    const arg = sep === -1 ? "" : id.slice(sep + 1);

    switch (id) {
      case "menu:order":
        return this.ok(conv, await this.categories(conv, who, 0));
      case "menu:search":
        conv.state = "search_prompt";
        return this.ok(conv, [
          text("¿Qué producto buscas? 🔎 Escribe una palabra, por ejemplo: *aceite*"),
        ]);
      case "menu:orders":
        return this.ok(conv, await this.orders(conv, who));
      case "cart:add":
        return this.ok(conv, await this.categories(conv, who, 0));
      case "cart:remove":
        return this.ok(conv, this.removeList(conv, who));
      case "cart:confirm":
        return this.confirm(conv, who, messageId);
      case "qty:other":
        if (!conv.context.sku) return this.ok(conv, this.menu(conv, who, false));
        conv.state = "qty_text";
        return this.ok(conv, [text("Escribe la cantidad con números, por ejemplo: *15*")]);
      case "more":
        return this.more(conv, who);
      case "back":
        return this.back(conv, who);
    }

    if (kind === "cat" && arg) return this.productsOf(conv, who, { category: arg });
    if (kind === "sku" && arg) return this.chooseProduct(conv, who, arg);
    if (kind === "qty") {
      const n = parseQuantity(arg);
      if (typeof n === "number" && conv.context.sku) return this.addToCart(conv, who, n);
    }
    if (kind === "rm" && arg) return this.removeLine(conv, who, arg);

    // Un botón de una pantalla vieja que ya no tiene sentido.
    return this.ok(conv, [
      text("Esa opción ya no está disponible 🙈"),
      ...this.menu(conv, who, false),
    ]);
  }

  // ---- Qué hacer con un texto ----------------------------------------------------------------------------------

  private async onText(
    conv: Conversation,
    who: Who,
    raw: string,
    normalized: string,
  ): Promise<EngineOutput> {
    if (conv.state === "qty" || conv.state === "qty_text") {
      const n = parseQuantity(raw);
      if (n === "too_big") {
        return this.keep(conv, [
          text(`El máximo por producto es ${ORDER_MAX_QUANTITY}. Escribe una cantidad menor.`),
        ]);
      }
      if (n !== null) return this.addToCart(conv, who, n);
      return this.miss(conv, who, "Escribe solo el número de unidades, por ejemplo: *6*");
    }
    if (/^\d+$/.test(normalized)) {
      return this.miss(conv, who, "Escribe el nombre de lo que buscas, por ejemplo: *aceite*");
    }
    const query = raw.trim();
    if (query.length < 2)
      return this.miss(conv, who, "Escribe al menos dos letras de lo que buscas.");
    return this.productsOf(conv, who, { query });
  }

  // ---- Pantallas -----------------------------------------------------------------------------------------------

  private menu(conv: Conversation, who: Who, greet: boolean): Out[] {
    conv.state = "menu";
    conv.context = { cart: conv.context.cart };
    const hello = greet ? `¡Hola, ${who.name}! 👋 Bienvenido a *${who.store.name}*.\n\n` : "";
    const pending = conv.context.cart.length
      ? `Tienes un pedido empezado (${conv.context.cart.length} producto${conv.context.cart.length === 1 ? "" : "s"}) 🛒\n\n`
      : "";
    return [
      buttons(
        `${hello}${pending}¿Qué quieres hacer? 👇\n\nSi prefieres hablar con una persona, escribe *asesor*.`,
        [
          { id: "menu:order", title: "🛒 Hacer pedido" },
          { id: "menu:search", title: "🔎 Buscar producto" },
          { id: "menu:orders", title: "📦 Mis pedidos" },
        ],
      ),
    ];
  }

  private async categories(conv: Conversation, who: Who, offset: number): Promise<Out[]> {
    const all = await this.catalog.categories(who);
    if (all.length === 0) {
      return [text("Todavía no hay productos disponibles 😕"), ...this.menu(conv, who, false)];
    }
    const usable = all.filter((c) => rowId("cat", c.name) !== null);
    if (usable.length === 0) {
      return [text("Todavía no hay productos disponibles 😕"), ...this.menu(conv, who, false)];
    }
    const page = usable.slice(offset, offset + CATEGORY_PAGE);
    const hasMore = offset + CATEGORY_PAGE < usable.length;
    conv.state = "categories";
    conv.context = { cart: conv.context.cart, offset };
    const rows = page.map((c) => ({
      id: rowId("cat", c.name) as string,
      title: c.name,
      description: `${c.count} producto${c.count === 1 ? "" : "s"}`,
    }));
    if (hasMore) rows.push({ id: "more", title: "➡️ Ver más categorías", description: "" });
    return [list("¿De qué categoría? 👇", "Ver categorías", rows)];
  }

  private async productsOf(
    conv: Conversation,
    who: Who,
    filter: { category?: string; query?: string },
    offset = 0,
  ): Promise<EngineOutput> {
    const res = await this.catalog.products(who, { ...filter, offset, limit: PAGE });
    if (res.total === 0) {
      if (filter.query !== undefined) {
        return this.miss(
          conv,
          who,
          `No encontré nada para “${clip(filter.query, 30)}”. Prueba con otra palabra o mira las categorías.`,
          [{ id: "menu:order", title: "🛒 Ver categorías" }],
        );
      }
      return this.ok(conv, [
        text("Esa categoría no tiene productos por ahora 😕"),
        ...(await this.categories(conv, who, 0)),
      ]);
    }
    conv.state = "products";
    conv.context = { cart: conv.context.cart, ...filter, offset };
    const rows = res.items
      .filter((p) => rowId("sku", p.sku) !== null)
      .map((p) => ({
        id: rowId("sku", p.sku) as string,
        title: p.name,
        description: `${formatUsd(p.unitPriceUsd)} · ${formatBs(usdToBs(p.unitPriceUsd, res.rateBs))}`,
      }));
    if (offset + PAGE < res.total)
      rows.push({ id: "more", title: "➡️ Ver más productos", description: "" });
    rows.push({ id: "back", title: "↩️ Volver", description: "" });
    const head =
      filter.category !== undefined
        ? `*${filter.category}* — elige un producto 👇`
        : `Encontré ${res.total} producto${res.total === 1 ? "" : "s"} para “${clip(filter.query ?? "", 30)}” 👇`;
    return this.ok(conv, [list(head, "Ver productos", rows)]);
  }

  private async chooseProduct(conv: Conversation, who: Who, sku: string): Promise<EngineOutput> {
    const found = await this.catalog.product(who, sku);
    if (!found) {
      return this.ok(conv, [
        text("Ese producto ya no está disponible 🙈"),
        ...(await this.categories(conv, who, 0)),
      ]);
    }
    const { product: p, rateBs } = found;
    conv.state = "qty";
    conv.context = { ...conv.context, sku: p.sku, productName: p.name };
    const stock =
      p.stock > 0
        ? `Hay ${p.stock} disponibles.`
        : "Ahora mismo no hay existencias; igual puedes reservarlo y la tienda te confirma.";
    return this.ok(conv, [
      list(
        `*${p.name}*\n${money(p.unitPriceUsd, rateBs)} c/u\n${stock}\n\n¿Cuántas unidades quieres? 👇`,
        "Elegir cantidad",
        [
          ...QTY_CHOICES.map((n) => ({ id: `qty:${n}`, title: String(n), description: "" })),
          { id: "qty:other", title: "✍️ Otra cantidad", description: "" },
          { id: "back", title: "↩️ Volver", description: "" },
        ],
      ),
    ]);
  }

  private async addToCart(conv: Conversation, who: Who, quantity: number): Promise<EngineOutput> {
    const { sku, productName } = conv.context;
    if (!sku) return this.ok(conv, this.menu(conv, who, false));
    const cart = conv.context.cart;
    const existing = cart.find((l) => l.sku === sku);
    if (!existing && cart.length >= ORDER_MAX_LINES) {
      return this.keep(conv, [
        text(`Tu pedido ya tiene el máximo de ${ORDER_MAX_LINES} productos.`),
      ]);
    }
    const total = Math.min((existing?.quantity ?? 0) + quantity, ORDER_MAX_QUANTITY);
    if (existing) existing.quantity = total;
    else cart.push({ sku, name: productName ?? sku, quantity: total });
    conv.context = { cart };
    return this.ok(
      conv,
      await this.summary(conv, who, `✅ Agregué *${quantity} × ${productName ?? sku}*`),
    );
  }

  /** Resumen del pedido con precios de la API y los tres botones: confirmar, agregar, quitar. */
  private async summary(conv: Conversation, who: Who, prefix?: string): Promise<Out[]> {
    if (conv.context.cart.length === 0) return this.menu(conv, who, false);
    const quote = await this.catalog.quote(
      who,
      conv.context.cart.map((l) => ({ sku: l.sku, quantity: l.quantity })),
    );
    // Lo que ya no se vende sale del pedido (y se avisa).
    let notice = "";
    if (quote.unavailable.length > 0) {
      const gone = new Set(quote.unavailable);
      const removed = conv.context.cart.filter((l) => gone.has(l.sku)).map((l) => l.name);
      conv.context.cart = conv.context.cart.filter((l) => !gone.has(l.sku));
      notice = `⚠️ Ya no está disponible: ${removed.join(", ")}.\n\n`;
      if (conv.context.cart.length === 0)
        return [text(notice.trim()), ...this.menu(conv, who, false)];
    }
    conv.state = "cart";
    conv.context = { cart: conv.context.cart };
    const lines = quote.lines.filter((l) => !quote.unavailable.includes(l.sku));
    const shown = lines
      .slice(0, MAX_SUMMARY_LINES)
      .map((l) => `• ${l.quantity} × ${clip(l.name, 32)} — ${formatUsd(l.lineTotalUsd)}`);
    if (lines.length > MAX_SUMMARY_LINES) shown.push(`… y ${lines.length - MAX_SUMMARY_LINES} más`);
    const footer =
      who.kind === "consumer"
        ? "\n\n🏪 Es una reserva: pagas en la tienda cuando pases a retirarla."
        : "";
    return [
      buttons(
        `${prefix ? `${prefix}\n\n` : ""}${notice}🧾 *Tu pedido*\n${shown.join("\n")}\n\n*Total: ${money(quote.totalUsd, quote.rateBs)}*${footer}`,
        [
          { id: "cart:confirm", title: "✅ Confirmar pedido" },
          { id: "cart:add", title: "➕ Agregar más" },
          { id: "cart:remove", title: "➖ Quitar" },
        ],
      ),
    ];
  }

  private removeList(conv: Conversation, who: Who): Out[] {
    const cart = conv.context.cart;
    if (cart.length === 0) return [text("Tu pedido está vacío."), ...this.menu(conv, who, false)];
    conv.state = "remove";
    conv.context = { cart };
    const rows = cart
      .filter((l) => rowId("rm", l.sku) !== null)
      .slice(0, 8)
      .map((l) => ({
        id: rowId("rm", l.sku) as string,
        title: l.name,
        description: `${l.quantity} unidad${l.quantity === 1 ? "" : "es"} · toca para quitarlo`,
      }));
    rows.push({ id: "rm:*", title: "🗑 Quitar todo", description: "" });
    rows.push({ id: "back", title: "↩️ Volver", description: "" });
    return [list("¿Qué quieres quitar? 👇", "Elegir producto", rows)];
  }

  private async removeLine(conv: Conversation, who: Who, sku: string): Promise<EngineOutput> {
    if (sku === "*") {
      conv.context = { cart: [] };
      return this.ok(conv, [text("Listo, vacié tu pedido 👍"), ...this.menu(conv, who, false)]);
    }
    const before = conv.context.cart.length;
    const removed = conv.context.cart.find((l) => l.sku === sku);
    conv.context.cart = conv.context.cart.filter((l) => l.sku !== sku);
    if (conv.context.cart.length === before) return this.ok(conv, await this.summary(conv, who));
    return this.ok(conv, await this.summary(conv, who, `🗑 Quité *${removed?.name ?? sku}*`));
  }

  private async confirm(conv: Conversation, who: Who, messageId: string): Promise<EngineOutput> {
    if (conv.context.cart.length === 0) {
      return this.ok(conv, [text("Tu pedido está vacío 🙈"), ...this.menu(conv, who, false)]);
    }
    const lines = conv.context.cart.map((l) => ({ sku: l.sku, quantity: l.quantity }));
    // La clave es el mensaje que tocó «Confirmar»: si el tick se repite, devuelve el mismo pedido.
    const res = await this.catalog.place(who, lines, `wa:${messageId}`);

    if (res.ok) {
      conv.context = { cart: [] };
      const tail =
        who.kind === "consumer"
          ? "Pasa por la tienda a pagarlo y retirarlo 🏪"
          : "La tienda lo revisa y te avisa por aquí 🙌";
      const out = [
        text(
          `✅ *¡Pedido recibido!*\n\nNúmero: *${res.reference}*\nTotal: ${money(res.totalUsd, res.rateBs)}\n\n${tail}`,
        ),
        ...this.menu(conv, who, false),
      ];
      return { ...this.ok(conv, out), orderReference: res.reference };
    }
    if (res.code === "credit_limit_exceeded") {
      return this.handoff(conv, who, "credit", res);
    }
    // Productos que dejaron de existir entre el resumen y la confirmación.
    const gone = new Set(res.skus);
    conv.context.cart = conv.context.cart.filter((l) => !gone.has(l.sku));
    return this.ok(
      conv,
      await this.summary(conv, who, "⚠️ Algunos productos ya no están disponibles y los quité."),
    );
  }

  private async orders(conv: Conversation, who: Who): Promise<Out[]> {
    const rows: OrderSummary[] = await this.catalog.recentOrders(who, 5);
    conv.state = "menu";
    if (rows.length === 0) {
      return [text("Todavía no tienes pedidos 📭"), ...this.menu(conv, who, false)];
    }
    const lines = rows.map((o) => {
      const d = o.createdAt;
      const day = `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      return `• *${o.reference}* · ${day} · ${formatUsd(o.totalUsd)}\n   ${STATUS_LABEL[o.status] ?? o.status}`;
    });
    return [
      text(`📦 *Tus últimos pedidos*\n\n${lines.join("\n")}`),
      ...this.menu(conv, who, false),
    ];
  }

  // ---- Navegación ----------------------------------------------------------------------------------------------

  private async more(conv: Conversation, who: Who): Promise<EngineOutput> {
    const offset = conv.context.offset ?? 0;
    if (conv.state === "categories")
      return this.ok(conv, await this.categories(conv, who, offset + CATEGORY_PAGE));
    if (conv.state === "products") {
      const { category, query } = conv.context;
      return this.productsOf(
        conv,
        who,
        category !== undefined ? { category } : { query },
        offset + PAGE,
      );
    }
    return this.ok(conv, this.menu(conv, who, false));
  }

  private async back(conv: Conversation, who: Who): Promise<EngineOutput> {
    if (conv.state === "qty" || conv.state === "qty_text") {
      const { category, query, offset } = conv.context;
      if (category !== undefined || query !== undefined) {
        return this.productsOf(
          conv,
          who,
          category !== undefined ? { category } : { query },
          offset ?? 0,
        );
      }
      return this.ok(conv, await this.categories(conv, who, 0));
    }
    if (conv.state === "products") {
      return conv.context.query !== undefined
        ? this.ok(conv, this.menu(conv, who, false))
        : this.ok(conv, await this.categories(conv, who, 0));
    }
    if (conv.state === "remove") return this.ok(conv, await this.summary(conv, who));
    return this.ok(conv, this.menu(conv, who, false));
  }

  // ---- Resultados ----------------------------------------------------------------------------------------------

  private ok(conv: Conversation, out: Out[]): EngineOutput {
    conv.misses = 0;
    return { conversation: conv, out };
  }

  /** Respuesta que no es un paso adelante (p. ej. un límite): no cuenta como malentendido. */
  private keep(conv: Conversation, out: Out[]): EngineOutput {
    return { conversation: conv, out };
  }

  /**
   * No se entendió. Al segundo malentendido seguido pasa a una persona; antes, explica y vuelve a mostrar el paso
   * donde estaba la persona (nunca la deja sin saber qué hacer).
   */
  private async miss(
    conv: Conversation,
    who: Who,
    hint: string,
    extraButtons?: Array<{ id: string; title: string }>,
  ): Promise<EngineOutput> {
    conv.misses += 1;
    if (conv.misses >= MISSES_BEFORE_HANDOFF) return this.handoff(conv, who, "misses");
    const out: Out[] = [
      text(`${hint}\n\nSi prefieres, escribe *asesor* y te paso con una persona.`),
    ];
    if (extraButtons)
      out.push(buttons("¿Qué hacemos? 👇", [...extraButtons, { id: "menu", title: "🏠 Menú" }]));
    else {
      const misses = conv.misses;
      out.push(...(await this.redisplay(conv, who)));
      conv.misses = misses; // volver a mostrar la pantalla no cuenta como un acierto
    }
    return { conversation: conv, out };
  }

  private async redisplay(conv: Conversation, who: Who): Promise<Out[]> {
    switch (conv.state) {
      case "categories":
        return this.categories(conv, who, conv.context.offset ?? 0);
      case "qty":
      case "qty_text":
        return conv.context.sku
          ? (await this.chooseProduct(conv, who, conv.context.sku)).out
          : this.menu(conv, who, false);
      case "cart":
        return this.summary(conv, who);
      case "remove":
        return this.removeList(conv, who);
      case "search_prompt":
        return [text("Escribe una palabra de lo que buscas, por ejemplo: *aceite*")];
      case "products": {
        const { category, query, offset } = conv.context;
        const res = await this.productsOf(
          conv,
          who,
          category !== undefined ? { category } : { query },
          offset ?? 0,
        );
        return res.out;
      }
      default:
        return this.menu(conv, who, false);
    }
  }

  private handoff(
    conv: Conversation,
    who: Who,
    reason: HandoffReason,
    credit?: { availableUsd: number; totalUsd: number },
  ): EngineOutput {
    conv.mode = "human";
    conv.misses = 0;
    const lead =
      reason === "credit" && credit
        ? `Este pedido (${formatUsd(credit.totalUsd)}) supera el crédito que tienes disponible (${formatUsd(credit.availableUsd)}). `
        : "";
    return {
      conversation: conv,
      handoff: reason,
      out: [
        text(
          `${lead}Te paso con una persona de *${who.store.name}* 🙌 Te escribirán por aquí en cuanto puedan. Mientras tanto yo no te contesto.`,
        ),
      ],
    };
  }
}
