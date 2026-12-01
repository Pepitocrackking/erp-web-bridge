import { extractInboundMessages } from "./webhook-payload";

const PNID = "1122334455";

function payload(messages: unknown[], extra: Record<string, unknown> = {}) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "WABA",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: { display_phone_number: "58412000000", phone_number_id: PNID },
              contacts: [{ profile: { name: "Ana" }, wa_id: "584141234567" }],
              messages,
              ...extra,
            },
          },
        ],
      },
    ],
  };
}

describe("extractInboundMessages", () => {
  it("lee un texto: número receptor, remitente en E.164, id y momento", () => {
    const r = extractInboundMessages(
      payload([
        {
          from: "584141234567",
          id: "wamid.AAA",
          timestamp: "1764547200",
          type: "text",
          text: { body: "hola" },
        },
      ]),
    );
    expect(r.malformed).toBe(false);
    expect(r.messages).toEqual([
      {
        phoneNumberId: PNID,
        waMessageId: "wamid.AAA",
        fromPhone: "+584141234567",
        type: "text",
        sentAt: new Date(1764547200 * 1000),
        message: {
          from: "584141234567",
          id: "wamid.AAA",
          timestamp: "1764547200",
          type: "text",
          text: { body: "hola" },
        },
      },
    ]);
  });

  it("lee respuestas de botón y de lista", () => {
    const r = extractInboundMessages(
      payload([
        {
          from: "584141234567",
          id: "wamid.B",
          type: "interactive",
          interactive: { type: "button_reply", button_reply: { id: "buscar", title: "Buscar" } },
        },
        {
          from: "584141234567",
          id: "wamid.C",
          type: "interactive",
          interactive: { type: "list_reply", list_reply: { id: "sku:P00001", title: "P00001" } },
        },
      ]),
    );
    expect(r.messages.map((m) => [m.waMessageId, m.type])).toEqual([
      ["wamid.B", "interactive"],
      ["wamid.C", "interactive"],
    ]);
    expect(r.messages[0].sentAt).toBeNull();
  });

  it("junta los mensajes de varias entradas y cambios", () => {
    const one = payload([
      { from: "584141234567", id: "wamid.1", type: "text", text: { body: "a" } },
    ]);
    const two = payload([
      { from: "584149876543", id: "wamid.2", type: "text", text: { body: "b" } },
    ]);
    const both = { ...one, entry: [...one.entry, ...two.entry] };
    expect(extractInboundMessages(both).messages.map((m) => m.waMessageId)).toEqual([
      "wamid.1",
      "wamid.2",
    ]);
  });

  it("los estados de entrega no son mensajes (no se procesan)", () => {
    const r = extractInboundMessages(
      payload([], { statuses: [{ id: "wamid.X", status: "delivered", recipient_id: "58414" }] }),
    );
    expect(r).toEqual({
      malformed: false,
      messages: [],
      statuses: 1,
      statusUpdates: [
        {
          phoneNumberId: PNID,
          waMessageId: "wamid.X",
          status: "delivered",
          at: null,
          code: null,
          title: null,
        },
      ],
    });
  });

  it("extrae el estado de entrega con su código y motivo, sin teléfonos", () => {
    const r = extractInboundMessages(
      payload([], {
        statuses: [
          {
            id: "wamid.X",
            status: "failed",
            timestamp: "1764612000",
            recipient_id: "584121234567",
            errors: [{ code: 131026, title: "Message undeliverable" }],
          },
          { id: "wamid.Y", status: "sent" },
          { id: "wamid.Z", status: "inventado" },
          { status: "read" },
        ],
      }),
    );
    expect(r.statuses).toBe(4);
    expect(r.statusUpdates).toEqual([
      {
        phoneNumberId: PNID,
        waMessageId: "wamid.X",
        status: "failed",
        at: new Date(1764612000 * 1000),
        code: 131026,
        title: "Message undeliverable",
      },
      {
        phoneNumberId: PNID,
        waMessageId: "wamid.Y",
        status: "sent",
        at: null,
        code: null,
        title: null,
      },
    ]);
    expect(JSON.stringify(r.statusUpdates)).not.toContain("5841");
  });

  it("descarta lo que no sea del producto WhatsApp o de otro campo", () => {
    expect(extractInboundMessages({ object: "page", entry: [] })).toEqual({
      malformed: true,
      messages: [],
      statuses: 0,
      statusUpdates: [],
    });
    const other = payload([
      { from: "584141234567", id: "wamid.1", type: "text", text: { body: "a" } },
    ]);
    other.entry[0].changes[0].field = "account_update";
    expect(extractInboundMessages(other).messages).toEqual([]);
  });

  it.each([
    ["sin id", { from: "584141234567", type: "text" }],
    ["sin remitente", { id: "wamid.1", type: "text" }],
    ["remitente no numérico", { from: "no-es-un-numero", id: "wamid.1", type: "text" }],
    ["remitente demasiado corto", { from: "12345", id: "wamid.1", type: "text" }],
    ["id vacío", { from: "584141234567", id: "", type: "text" }],
    ["id gigante", { from: "584141234567", id: "w".repeat(300), type: "text" }],
    ["sin tipo", { from: "584141234567", id: "wamid.1" }],
  ])("ignora un mensaje malformado (%s) sin tumbar a los demás", (_n, bad) => {
    const good = { from: "584141234567", id: "wamid.OK", type: "text", text: { body: "ok" } };
    const r = extractInboundMessages(payload([bad, good]));
    expect(r.messages.map((m) => m.waMessageId)).toEqual(["wamid.OK"]);
  });

  it("sin phone_number_id en los metadatos no hay a quién atribuir el mensaje", () => {
    const p = payload([{ from: "584141234567", id: "wamid.1", type: "text", text: { body: "a" } }]);
    delete (p.entry[0].changes[0].value.metadata as Record<string, unknown>).phone_number_id;
    expect(extractInboundMessages(p).messages).toEqual([]);
  });

  it.each([null, undefined, 5, "texto", [], {}, { object: "whatsapp_business_account" }])(
    "un cuerpo que no es un webhook de WhatsApp (%p) es malformado, no un error",
    (body) => {
      const r = extractInboundMessages(body);
      expect(r.messages).toEqual([]);
      expect(r.malformed).toBe(true);
    },
  );

  it("un timestamp absurdo se ignora en vez de fallar", () => {
    const r = extractInboundMessages(
      payload([
        {
          from: "584141234567",
          id: "wamid.T",
          timestamp: "no-es-un-numero",
          type: "text",
          text: { body: "a" },
        },
      ]),
    );
    expect(r.messages[0].sentAt).toBeNull();
  });
});
