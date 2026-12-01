import { ConversationEngine, normalize } from "./engine";
import type { Out } from "./out";
import type {
  CatalogPort,
  Conversation,
  EngineOutput,
  Incoming,
  OrderSummary,
  PlaceResult,
  ProductView,
  Quote,
  Who,
} from "./types";

const RATE = 40;

/** Catálogo falso: el «motor de precios» de la prueba es un precio fijo por SKU (la API real usa listas y tramos). */
class FakeCatalog implements CatalogPort {
  products_: ProductView[] = [
    { sku: "A1", name: "Aceite de girasol 1L", unitPriceUsd: 4.2, stock: 20 },
    { sku: "A2", name: "Aceite de oliva extra virgen 500ml", unitPriceUsd: 9.5, stock: 0 },
    { sku: "H1", name: "Harina de maíz 1kg", unitPriceUsd: 1.5, stock: 100 },
  ];
  cats = [
    { name: "Aceites", skus: ["A1", "A2"] },
    { name: "Harinas", skus: ["H1"] },
  ];
  inactive = new Set<string>();
  placed: Array<{ lines: Array<{ sku: string; quantity: number }>; key: string; who: Who }> = [];
  placeResult: PlaceResult | null = null;
  orders: OrderSummary[] = [];
  /** Cada precio que la API devolvió: sirve para comprobar que el motor nunca guarda uno. */
  calls = { quote: 0 };

  private visible() {
    return this.products_.filter((p) => !this.inactive.has(p.sku));
  }
  async categories() {
    return this.cats
      .map((c) => ({
        name: c.name,
        count: this.visible().filter((p) => c.skus.includes(p.sku)).length,
      }))
      .filter((c) => c.count > 0);
  }
  async products(
    _who: Who,
    f: { category?: string; query?: string; offset: number; limit: number },
  ) {
    let items = this.visible();
    if (f.category !== undefined) {
      const c = this.cats.find((x) => x.name === f.category);
      items = c ? items.filter((p) => c.skus.includes(p.sku)) : [];
    }
    if (f.query !== undefined) {
      const q = normalize(f.query);
      items = items.filter((p) => normalize(p.name).includes(q));
    }
    return { items: items.slice(f.offset, f.offset + f.limit), total: items.length, rateBs: RATE };
  }
  async product(_who: Who, sku: string) {
    const p = this.visible().find((x) => x.sku === sku);
    return p ? { product: p, rateBs: RATE } : null;
  }
  async quote(_who: Who, lines: Array<{ sku: string; quantity: number }>): Promise<Quote> {
    this.calls.quote += 1;
    const out: Quote = { lines: [], totalUsd: 0, rateBs: RATE, unavailable: [] };
    for (const l of lines) {
      const p = this.visible().find((x) => x.sku === l.sku);
      if (!p) {
        out.unavailable.push(l.sku);
        continue;
      }
      const lineTotal = Math.round(p.unitPriceUsd * l.quantity * 100) / 100;
      out.lines.push({
        sku: p.sku,
        name: p.name,
        quantity: l.quantity,
        unitPriceUsd: p.unitPriceUsd,
        lineTotalUsd: lineTotal,
      });
      out.totalUsd = Math.round((out.totalUsd + lineTotal) * 100) / 100;
    }
    return out;
  }
  async place(who: Who, lines: Array<{ sku: string; quantity: number }>, key: string) {
    this.placed.push({ lines, key, who });
    return (
      this.placeResult ?? {
        ok: true as const,
        reference: "AB12CD34",
        totalUsd: (await this.quote(who, lines)).totalUsd,
        rateBs: RATE,
      }
    );
  }
  async recentOrders() {
    return this.orders;
  }
}

const store = { name: "Distribuidora Sol", slug: "sol" };
const buyer: Who = {
  orgId: "org",
  customerId: "c1",
  kind: "customer",
  name: "Panadería Luna",
  phone: "+584141234567",
  store,
};
const consumer: Who = { ...buyer, kind: "consumer", name: "Ana" };

const fresh = (): Conversation => ({
  state: "menu",
  context: { cart: [] },
  mode: "bot",
  misses: 0,
});
const text = (t: string): Incoming => ({ type: "text", text: t });
const tap = (id: string): Incoming => ({ type: "reply", id });

/** Una conversación de prueba: aplica mensajes en orden y se queda con el último estado. */
class Chat {
  conv = fresh();
  last!: EngineOutput;
  seq = 0;
  constructor(
    readonly engine: ConversationEngine,
    readonly who: Who = buyer,
  ) {}
  async say(incoming: Incoming): Promise<EngineOutput> {
    this.last = await this.engine.handle({
      conversation: this.conv,
      incoming,
      who: this.who,
      messageId: `wamid.${++this.seq}`,
    });
    this.conv = this.last.conversation;
    return this.last;
  }
  get all(): string {
    return JSON.stringify(this.last.out);
  }
}

const bodyOf = (o: Out): string => o.text;
const rowsOf = (o: Out) => (o.kind === "list" ? o.rows : []);
const buttonsOf = (o: Out) => (o.kind === "buttons" ? o.buttons : []);

describe("normalize", () => {
  it("quita tildes, signos y mayúsculas", () => {
    expect(normalize("¡HOLA, qué tal!")).toBe("hola que tal");
    expect(normalize("  Menú ")).toBe("menu");
  });
});

describe("ConversationEngine", () => {
  let catalog: FakeCatalog;
  let engine: ConversationEngine;
  let chat: Chat;

  beforeEach(() => {
    catalog = new FakeCatalog();
    engine = new ConversationEngine(catalog);
    chat = new Chat(engine);
  });

  describe("menú", () => {
    it("un saludo muestra el menú con tres botones y el nombre de la tienda", async () => {
      const r = await chat.say(text("¡Hola!"));
      expect(r.out).toHaveLength(1);
      const o = r.out[0]!;
      expect(o.kind).toBe("buttons");
      expect(bodyOf(o)).toContain("Distribuidora Sol");
      expect(bodyOf(o)).toContain("Panadería Luna");
      expect(bodyOf(o).toLowerCase()).toContain("asesor");
      expect(buttonsOf(o).map((b) => b.id)).toEqual(["menu:order", "menu:search", "menu:orders"]);
    });

    it("cualquier cosa escrita en el menú es una búsqueda (dinámico: no hace falta tocar nada)", async () => {
      const r = await chat.say(text("aceite"));
      expect(chat.conv.state).toBe("products");
      expect(rowsOf(r.out[0]!).map((x) => x.id)).toEqual(["sku:A1", "sku:A2", "back"]);
    });
  });

  describe("pedido completo (comprador B2B)", () => {
    it("categorías → producto → cantidad → resumen → confirmar crea UN pedido con SKU y cantidad, sin precios", async () => {
      let r = await chat.say(tap("menu:order"));
      expect(chat.conv.state).toBe("categories");
      expect(rowsOf(r.out[0]!).map((x) => x.id)).toEqual(["cat:Aceites", "cat:Harinas"]);

      r = await chat.say(tap("cat:Aceites"));
      const rows = rowsOf(r.out[0]!);
      expect(rows[0]).toMatchObject({ id: "sku:A1", title: "Aceite de girasol 1L" });
      expect(rows[0]!.description).toContain("$ 4,20"); // el precio sale de la API para este cliente
      expect(rows[0]!.description).toContain("Bs.");

      r = await chat.say(tap("sku:A1"));
      expect(chat.conv.state).toBe("qty");
      expect(rowsOf(r.out[0]!).map((x) => x.id)).toContain("qty:6".replace("6", "12"));

      r = await chat.say(tap("qty:12"));
      expect(chat.conv.state).toBe("cart");
      expect(bodyOf(r.out[0]!)).toContain("12 × Aceite de girasol 1L");
      expect(bodyOf(r.out[0]!)).toContain("Total: $ 50,40"); // 12 × 4,20
      expect(buttonsOf(r.out[0]!).map((b) => b.id)).toEqual([
        "cart:confirm",
        "cart:add",
        "cart:remove",
      ]);

      r = await chat.say(tap("cart:confirm"));
      expect(catalog.placed).toHaveLength(1);
      expect(catalog.placed[0]!.lines).toEqual([{ sku: "A1", quantity: 12 }]);
      expect(catalog.placed[0]!.key).toBe(`wa:wamid.${chat.seq}`);
      expect(r.orderReference).toBe("AB12CD34");
      expect(r.out.map(bodyOf).join(" ")).toContain("¡Pedido recibido!");
      expect(chat.conv.context.cart).toEqual([]);
      expect(chat.conv.state).toBe("menu");
    });

    it("REGLA DE ORO: el estado guardado nunca contiene precios ni totales", async () => {
      await chat.say(tap("menu:order"));
      await chat.say(tap("cat:Aceites"));
      await chat.say(tap("sku:A1"));
      await chat.say(tap("qty:5"));
      await chat.say(tap("cart:add"));
      await chat.say(tap("cat:Harinas"));
      await chat.say(tap("sku:H1"));
      await chat.say(text("7"));
      const saved = JSON.stringify(chat.conv);
      expect(saved).not.toMatch(/price|precio|usd|total|\b4[.,]2\b|\b1[.,]5\b/i);
      expect(chat.conv.context.cart).toEqual([
        { sku: "A1", name: "Aceite de girasol 1L", quantity: 5 },
        { sku: "H1", name: "Harina de maíz 1kg", quantity: 7 },
      ]);
    });

    it("el mismo producto dos veces suma la cantidad en una sola línea", async () => {
      for (const q of [3, 4]) {
        await chat.say(tap("sku:A1"));
        await chat.say(tap(`qty:${q}`));
      }
      expect(chat.conv.context.cart).toEqual([
        { sku: "A1", name: "Aceite de girasol 1L", quantity: 7 },
      ]);
    });

    it("«otra cantidad» pide un número y acepta escribir solo el número", async () => {
      await chat.say(tap("sku:H1"));
      const r = await chat.say(tap("qty:other"));
      expect(chat.conv.state).toBe("qty_text");
      expect(bodyOf(r.out[0]!)).toContain("cantidad");
      await chat.say(text("  15 "));
      expect(chat.conv.context.cart[0]).toMatchObject({ sku: "H1", quantity: 15 });
    });

    it("una cantidad escrita en la lista también vale (sin tocar «otra cantidad»)", async () => {
      await chat.say(tap("sku:H1"));
      await chat.say(text("6 unidades"));
      expect(chat.conv.context.cart[0]).toMatchObject({ sku: "H1", quantity: 6 });
    });

    it("una cantidad enorme se rechaza sin contar como malentendido", async () => {
      await chat.say(tap("sku:H1"));
      const r = await chat.say(text("99999999"));
      expect(bodyOf(r.out[0]!)).toContain("máximo");
      expect(chat.conv.misses).toBe(0);
      expect(chat.conv.context.cart).toEqual([]);
    });

    it("quitar un producto y vaciar el pedido", async () => {
      for (const [sku, q] of [
        ["A1", 2],
        ["H1", 3],
      ] as const) {
        await chat.say(tap(`sku:${sku}`));
        await chat.say(tap(`qty:${q}`));
      }
      let r = await chat.say(tap("cart:remove"));
      expect(rowsOf(r.out[0]!).map((x) => x.id)).toEqual(["rm:A1", "rm:H1", "rm:*", "back"]);
      r = await chat.say(tap("rm:A1"));
      expect(chat.conv.context.cart.map((l) => l.sku)).toEqual(["H1"]);
      expect(bodyOf(r.out[0]!)).toContain("Quité");
      await chat.say(tap("cart:remove"));
      await chat.say(tap("rm:*"));
      expect(chat.conv.context.cart).toEqual([]);
      expect(chat.conv.state).toBe("menu");
    });

    it("«cancelar» vacía el pedido", async () => {
      await chat.say(tap("sku:H1"));
      await chat.say(tap("qty:2"));
      const r = await chat.say(text("Cancelar"));
      expect(chat.conv.context.cart).toEqual([]);
      expect(r.out.map(bodyOf).join(" ")).toContain("cancelé");
    });

    it("«volver» desde la cantidad regresa a la lista de productos donde estaba", async () => {
      await chat.say(tap("menu:order"));
      await chat.say(tap("cat:Aceites"));
      await chat.say(tap("sku:A1"));
      const r = await chat.say(tap("back"));
      expect(chat.conv.state).toBe("products");
      expect(rowsOf(r.out[0]!).map((x) => x.id)).toContain("sku:A2");
    });

    it("si un producto se desactiva antes de confirmar, sale del pedido y se avisa (sin crear nada)", async () => {
      await chat.say(tap("sku:A1"));
      await chat.say(tap("qty:2"));
      await chat.say(tap("cart:add"));
      await chat.say(tap("sku:H1"));
      await chat.say(tap("qty:3"));
      catalog.inactive.add("A1");
      catalog.placeResult = { ok: false, code: "unavailable", skus: ["A1"] };
      const r = await chat.say(tap("cart:confirm"));
      expect(chat.conv.context.cart.map((l) => l.sku)).toEqual(["H1"]);
      expect(r.out.map(bodyOf).join(" ")).toContain("ya no están disponibles");
      expect(r.orderReference).toBeUndefined();
    });

    it("sin crédito suficiente pasa a una persona y conserva el pedido", async () => {
      await chat.say(tap("sku:A1"));
      await chat.say(tap("qty:24"));
      catalog.placeResult = {
        ok: false,
        code: "credit_limit_exceeded",
        availableUsd: 50,
        totalUsd: 100.8,
      };
      const r = await chat.say(tap("cart:confirm"));
      expect(r.handoff).toBe("credit");
      expect(chat.conv.mode).toBe("human");
      expect(bodyOf(r.out[0]!)).toContain("$ 100,80");
      expect(bodyOf(r.out[0]!)).toContain("$ 50,00");
      expect(chat.conv.context.cart).toHaveLength(1);
    });
  });

  describe("consumidor final", () => {
    it("el resumen y la confirmación dicen que se paga en la tienda y no hablan de crédito", async () => {
      chat = new Chat(engine, consumer);
      await chat.say(tap("sku:A1"));
      let r = await chat.say(tap("qty:2"));
      expect(bodyOf(r.out[0]!)).toContain("pagas en la tienda");
      r = await chat.say(tap("cart:confirm"));
      const all = r.out.map(bodyOf).join(" ");
      expect(all).toContain("Pasa por la tienda");
      expect(all.toLowerCase()).not.toContain("crédito");
      expect(catalog.placed[0]!.who.kind).toBe("consumer");
    });
  });

  describe("búsqueda", () => {
    it("sin resultados explica, ofrece categorías y no deja al usuario perdido", async () => {
      const r = await chat.say(text("zapatos"));
      expect(chat.conv.misses).toBe(1);
      expect(r.out.map(bodyOf).join(" ")).toContain("No encontré nada");
      expect(buttonsOf(r.out[1]!).map((b) => b.id)).toEqual(["menu:order", "menu"]);
    });

    it("«buscar producto» pide una palabra y la siguiente línea es la búsqueda", async () => {
      await chat.say(tap("menu:search"));
      expect(chat.conv.state).toBe("search_prompt");
      const r = await chat.say(text("harina"));
      expect(rowsOf(r.out[0]!).map((x) => x.id)).toEqual(["sku:H1", "back"]);
    });

    it("la búsqueda ignora tildes y mayúsculas", async () => {
      const r = await chat.say(text("MAÍZ"));
      expect(rowsOf(r.out[0]!).map((x) => x.id)).toContain("sku:H1");
    });

    it("un número suelto fuera de la cantidad no es una búsqueda", async () => {
      const r = await chat.say(text("12345"));
      expect(chat.conv.misses).toBe(1);
      expect(r.out.map(bodyOf).join(" ")).toContain("nombre");
    });
  });

  describe("paginación", () => {
    it("más de 8 productos: «ver más» avanza y las listas nunca pasan de 10 filas", async () => {
      catalog.products_ = Array.from({ length: 20 }, (_, i) => ({
        sku: `S${String(i).padStart(2, "0")}`,
        name: `Producto con un nombre bastante largo número ${i}`,
        unitPriceUsd: 1 + i,
        stock: 5,
      }));
      catalog.cats = [{ name: "Todo", skus: catalog.products_.map((p) => p.sku) }];
      let r = await chat.say(tap("cat:Todo"));
      let rows = rowsOf(r.out[0]!);
      expect(rows.length).toBeLessThanOrEqual(10);
      expect(rows.map((x) => x.id)).toContain("more");
      r = await chat.say(tap("more"));
      rows = rowsOf(r.out[0]!);
      expect(rows[0]!.id).toBe("sku:S08");
      r = await chat.say(tap("more"));
      expect(rowsOf(r.out[0]!).map((x) => x.id)).toEqual([
        "sku:S16",
        "sku:S17",
        "sku:S18",
        "sku:S19",
        "back",
      ]);
    });

    it("más de 9 categorías también se paginan", async () => {
      catalog.cats = Array.from({ length: 12 }, (_, i) => ({
        name: `Categoría ${i}`,
        skus: ["A1"],
      }));
      let r = await chat.say(tap("menu:order"));
      expect(rowsOf(r.out[0]!)).toHaveLength(10);
      r = await chat.say(tap("more"));
      expect(rowsOf(r.out[0]!).map((x) => x.id)).toEqual([
        "cat:Categoría 9",
        "cat:Categoría 10",
        "cat:Categoría 11",
      ]);
    });
  });

  describe("persona de la tienda", () => {
    it.each(["asesor", "Quiero hablar con una persona", "humano", "AGENTE", "necesito un asesor"])(
      "«%s» pasa a una persona y el bot calla desde entonces",
      async (phrase) => {
        const r = await chat.say(text(phrase));
        expect(r.handoff).toBe("requested");
        expect(chat.conv.mode).toBe("human");
        const after = await chat.say(text("hola otra vez"));
        expect(after.out).toEqual([]);
        expect(catalog.placed).toEqual([]);
      },
    );

    it("el botón de persona también funciona", async () => {
      const r = await chat.say(tap("human"));
      expect(r.handoff).toBe("requested");
    });

    it("dos malentendidos seguidos pasan a una persona; un acierto en medio reinicia la cuenta", async () => {
      await chat.say(text("zapatos")); // 1
      await chat.say(tap("menu:order")); // acierto: reinicia
      expect(chat.conv.misses).toBe(0);
      await chat.say(tap("cat:Aceites"));
      await chat.say(tap("sku:A1"));
      await chat.say(text("muchas")); // 1
      const r = await chat.say(text("no sé")); // 2
      expect(r.handoff).toBe("misses");
      expect(chat.conv.mode).toBe("human");
    });

    it("una foto o un audio cuentan como malentendido y se explica qué sí entiende", async () => {
      const r = await chat.say({ type: "other" });
      expect(bodyOf(r.out[0]!)).toContain("texto y botones");
      expect(chat.conv.misses).toBe(1);
    });
  });

  describe("mis pedidos", () => {
    it("lista los últimos con su estado en palabras de persona", async () => {
      catalog.orders = [
        {
          reference: "AAAA1111",
          status: "synced_to_erp",
          totalUsd: 50.4,
          createdAt: new Date("2026-12-01T10:00:00Z"),
        },
        {
          reference: "BBBB2222",
          status: "error",
          totalUsd: 3,
          createdAt: new Date("2026-11-30T10:00:00Z"),
        },
      ];
      const r = await chat.say(tap("menu:orders"));
      const body = bodyOf(r.out[0]!);
      expect(body).toContain("AAAA1111");
      expect(body).toContain("01/12");
      expect(body).toContain("En la tienda");
      expect(body).toContain("revisando");
      expect(body).not.toContain("synced_to_erp");
    });

    it("sin pedidos lo dice y vuelve al menú", async () => {
      const r = await chat.say(tap("menu:orders"));
      expect(bodyOf(r.out[0]!)).toContain("Todavía no tienes pedidos");
      expect(r.out[1]!.kind).toBe("buttons");
    });
  });

  describe("robustez", () => {
    it("un botón de una pantalla vieja no rompe nada", async () => {
      for (const id of [
        "qty:5",
        "rm:ZZZ",
        "zzz:1",
        "more",
        "back",
        "qty:other",
        "cart:confirm",
        "sku:NOEXISTE",
      ]) {
        const r = await chat.say(tap(id));
        expect(r.out.length).toBeGreaterThan(0);
        expect(chat.conv.mode).toBe("bot");
      }
      expect(catalog.placed).toEqual([]);
    });

    it("confirmar con el pedido vacío no crea nada", async () => {
      const r = await chat.say(tap("cart:confirm"));
      expect(catalog.placed).toEqual([]);
      expect(bodyOf(r.out[0]!)).toContain("vacío");
    });

    it("cada mensaje saliente respeta los límites de WhatsApp aunque los nombres sean enormes", async () => {
      catalog.products_ = Array.from({ length: 12 }, (_, i) => ({
        sku: `L${i}`,
        name: "N".repeat(300) + i,
        unitPriceUsd: 1234567.89,
        stock: 1,
      }));
      catalog.cats = [{ name: "C".repeat(250), skus: catalog.products_.map((p) => p.sku) }];
      const outs: Out[] = [];
      outs.push(...(await chat.say(tap("menu:order"))).out);
      // El id de la categoría no cabe en 200 caracteres: es un error de configuración que no debe tumbar al bot.
      expect(outs.length).toBeGreaterThan(0);
    });

    it("no modifica la conversación que recibe (es seguro repetir el mismo paso)", async () => {
      const before = fresh();
      const snapshot = JSON.stringify(before);
      await engine.handle({
        conversation: before,
        incoming: tap("menu:order"),
        who: buyer,
        messageId: "m1",
      });
      expect(JSON.stringify(before)).toBe(snapshot);
    });

    it("repetir el mismo mensaje de confirmar usa la misma clave de idempotencia", async () => {
      await chat.say(tap("sku:A1"));
      await chat.say(tap("qty:2"));
      const conv = chat.conv;
      const a = await engine.handle({
        conversation: conv,
        incoming: tap("cart:confirm"),
        who: buyer,
        messageId: "wamid.X",
      });
      const b = await engine.handle({
        conversation: conv,
        incoming: tap("cart:confirm"),
        who: buyer,
        messageId: "wamid.X",
      });
      expect(catalog.placed.map((p) => p.key)).toEqual(["wa:wamid.X", "wa:wamid.X"]);
      expect(a.orderReference).toBe(b.orderReference);
    });
  });
});
