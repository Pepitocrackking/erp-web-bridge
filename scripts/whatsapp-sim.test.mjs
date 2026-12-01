import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { SIM_PHONE_ID, SIM_TOKEN, startSimulator, validateBody } from "./whatsapp-sim.mjs";

const body = (over = {}) => ({
  messaging_product: "whatsapp",
  to: "584141234567",
  type: "template",
  template: {
    name: "erp_bridge_pedido_recibido",
    language: { code: "es" },
    components: [{ type: "body", parameters: [{ type: "text", text: "A1B2C3D4" }, { type: "text", text: "USD 12,30" }] }],
  },
  ...over,
});

describe("simulador de WhatsApp", () => {
  let sim;
  let base;
  before(async () => {
    sim = await startSimulator({ port: 0 });
    base = `http://127.0.0.1:${sim.port}`;
  });
  after(() => sim.close());
  beforeEach(() => fetch(`${base}/__reset`, { method: "POST" }));

  const post = (b, token = SIM_TOKEN, phone = SIM_PHONE_ID) =>
    fetch(`${base}/v21.0/${phone}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(b),
    });
  const messages = async () => (await fetch(`${base}/__messages`)).json();

  it("recibe una plantilla, devuelve el id y deja el mensaje armado", async () => {
    const res = await post(body());
    assert.equal(res.status, 200);
    const j = await res.json();
    assert.match(j.messages[0].id, /^wamid\.SIM\d{6}$/);
    const [m] = await messages();
    assert.equal(m.id, j.messages[0].id);
    assert.equal(m.to, "+584141234567");
    assert.equal(m.text, "Recibimos tu pedido A1B2C3D4 por USD 12,30. Te avisaremos cuando llegue al sistema del comercio.");
  });

  it("rechaza como Meta: token, número emisor, plantilla, parámetros y destinatario", async () => {
    assert.equal((await post(body(), "otro")).status, 401);
    assert.equal((await post(body(), SIM_TOKEN, "OTRO")).status, 400);
    const noTemplate = body();
    noTemplate.template.name = "no_existe";
    const r404 = await post(noTemplate);
    assert.equal(r404.status, 404);
    assert.equal((await r404.json()).error.code, 132001);
    const fewParams = body();
    fewParams.template.components[0].parameters.pop();
    assert.equal((await (await post(fewParams)).json()).error.code, 132000);
    const newline = body();
    newline.template.components[0].parameters[0].text = "a\nb";
    assert.equal((await (await post(newline)).json()).error.code, 132018);
    assert.equal((await (await post(body({ to: "+584141234567" }))).json()).error.code, 131026);
    assert.equal((await post(body({ type: "text" }))).status, 400);
    assert.deepEqual(await messages(), []);
  });

  it("/__fail programa fallas y luego vuelve a la normalidad", async () => {
    await fetch(`${base}/__fail`, { method: "POST", body: JSON.stringify({ times: 2, status: 503, code: 2 }) });
    assert.equal((await post(body())).status, 503);
    assert.equal((await post(body())).status, 503);
    assert.equal((await post(body())).status, 200);
    assert.equal((await messages()).length, 1);
    await fetch(`${base}/__fail`, { method: "POST", body: JSON.stringify({ status: 429, code: 130429, retryAfter: 7 }) });
    const limited = await post(body());
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "7");
  });

  it("validateBody es pura y /__reset limpia", async () => {
    assert.equal(validateBody(body()), null);
    assert.equal(validateBody(null).status, 400);
    await post(body());
    await fetch(`${base}/__reset`, { method: "POST" });
    assert.deepEqual(await messages(), []);
  });
});

describe("simulador de WhatsApp: conversación (texto libre, botones y mensajes entrantes)", () => {
  let sim;
  let base;
  let hook;
  let hookUrl;
  const received = [];
  const SECRET = "secreto-de-prueba-del-simulador";
  before(async () => {
    const { createServer } = await import("node:http");
    hook = createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        received.push({ body: Buffer.concat(chunks).toString(), signature: req.headers["x-hub-signature-256"] });
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      });
    });
    await new Promise((r) => hook.listen(0, "127.0.0.1", r));
    hookUrl = `http://127.0.0.1:${hook.address().port}/hook`;
    sim = await startSimulator({ port: 0, webhookUrl: hookUrl, appSecret: SECRET });
    base = `http://127.0.0.1:${sim.port}`;
  });
  after(async () => {
    await sim.close();
    await new Promise((r) => hook.close(r));
  });
  beforeEach(async () => {
    received.length = 0;
    await fetch(`${base}/__reset`, { method: "POST" });
  });

  const PN = "123456789012";
  const send = (b, pn = PN) =>
    fetch(`${base}/v21.0/${pn}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${SIM_TOKEN}` },
      body: JSON.stringify(b),
    });
  const text = (to, body) => ({ messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { preview_url: false, body } });
  const inbound = (b) =>
    fetch(`${base}/__inbound`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, json: await r.json() }));

  it("acepta cualquier número emisor de solo dígitos (el de cada tienda)", async () => {
    await inbound({ phoneNumberId: PN, from: "584141234567", text: "hola" });
    assert.equal((await send(text("584141234567", "hola"))).status, 200);
    assert.equal((await send(text("584141234567", "hola"), "no-es-un-numero")).status, 400);
  });

  it("rechaza texto libre si el cliente no escribió en las últimas 24 h (131047) y lo acepta después", async () => {
    const closed = await send(text("584141234567", "hola"));
    assert.equal(closed.status, 400);
    assert.equal((await closed.json()).error.code, 131047);

    await inbound({ phoneNumberId: PN, from: "+584141234567", text: "hola" });
    const open = await send(text("584141234567", "Hola, ¿en qué te ayudo?"));
    assert.equal(open.status, 200);
    const [m] = await (await fetch(`${base}/__messages`)).json();
    assert.equal(m.type, "text");
    assert.equal(m.text, "Hola, ¿en qué te ayudo?");
    assert.equal(m.to, "+584141234567");
  });

  it("__window cierra o abre la ventana para las pruebas", async () => {
    await inbound({ phoneNumberId: PN, from: "584141234567", text: "hola" });
    await fetch(`${base}/__window`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: "+584141234567", hoursAgo: 30 }) });
    assert.equal((await send(text("584141234567", "x"))).status, 400);
    await fetch(`${base}/__window`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phone: "+584141234567", hoursAgo: 2 }) });
    assert.equal((await send(text("584141234567", "x"))).status, 200);
  });

  it("la plantilla siempre se acepta, aunque la ventana esté cerrada", async () => {
    assert.equal((await send(body({ to: "584149999999" }))).status, 200);
  });

  it("valida botones y listas con los límites de Meta", async () => {
    await inbound({ phoneNumberId: PN, from: "584141234567", text: "hola" });
    const buttons = (items) => ({ messaging_product: "whatsapp", to: "584141234567", type: "interactive", interactive: { type: "button", body: { text: "¿Seguimos?" }, action: { buttons: items.map(([id, title]) => ({ type: "reply", reply: { id, title } })) } } });
    assert.equal((await send(buttons([["a", "Sí"], ["b", "No"]]))).status, 200);
    assert.equal((await send(buttons([["a", "Sí"], ["b", "No"], ["c", "Quizá"], ["d", "Otro"]]))).status, 400, "más de 3 botones");
    assert.equal((await send(buttons([["a", "Un título de botón demasiado largo"]]))).status, 400, "título de más de 20");
    assert.equal((await send(buttons([["a", "Sí"], ["a", "No"]]))).status, 400, "ids repetidos");

    const list = (rows, button = "Ver") => ({ messaging_product: "whatsapp", to: "584141234567", type: "interactive", interactive: { type: "list", body: { text: "Elige" }, action: { button, sections: [{ rows }] } } });
    assert.equal((await send(list([{ id: "1", title: "Aceites", description: "uno" }]))).status, 200);
    assert.equal((await send(list(Array.from({ length: 11 }, (_, i) => ({ id: String(i), title: `Fila ${i}` }))))).status, 400, "más de 10 filas");
    assert.equal((await send(list([{ id: "1", title: "Un título de fila que pasa de los 24" }]))).status, 400);
    assert.equal((await send(list([{ id: "1", title: "ok" }], ""))).status, 400, "botón de lista vacío");
  });

  it("__inbound firma lo que manda con HMAC-SHA256 del secreto y usa la forma del webhook de Meta", async () => {
    const { createHmac } = await import("node:crypto");
    const r = await inbound({ phoneNumberId: PN, from: "584141234567", button: { id: "menu:order", title: "Hacer pedido" } });
    assert.equal(r.status, 200);
    assert.equal(r.json.webhookStatus, 200);
    assert.equal(received.length, 1);
    const expected = "sha256=" + createHmac("sha256", SECRET).update(received[0].body).digest("hex");
    assert.equal(received[0].signature, expected);
    const msg = JSON.parse(received[0].body).entry[0].changes[0].value;
    assert.equal(msg.metadata.phone_number_id, PN);
    assert.equal(msg.messages[0].from, "584141234567");
    assert.equal(msg.messages[0].type, "interactive");
    assert.deepEqual(msg.messages[0].interactive.button_reply, { id: "menu:order", title: "Hacer pedido" });
  });

  it("__inbound puede mandar una firma inválida a propósito", async () => {
    await inbound({ phoneNumberId: PN, from: "584141234567", text: "hola", badSignature: true });
    const { createHmac } = await import("node:crypto");
    assert.notEqual(received[0].signature, "sha256=" + createHmac("sha256", SECRET).update(received[0].body).digest("hex"));
  });

  it("__inbound valida lo que recibe", async () => {
    assert.equal((await inbound({ phoneNumberId: PN, from: "12", text: "x" })).status, 400);
    assert.equal((await inbound({ phoneNumberId: "x", from: "584141234567", text: "x" })).status, 400);
    assert.equal((await inbound({ phoneNumberId: PN, from: "584141234567" })).status, 400);
  });

  const status = (b) =>
    fetch(`${base}/__status`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, json: await r.json() }));

  it("__status emite un estado de entrega firmado, con el error de Meta si falló", async () => {
    const { createHmac } = await import("node:crypto");
    await inbound({ phoneNumberId: PN, from: "584141234567", text: "hola" }); // abre la ventana de 24 h
    received.length = 0;
    const id = (await (await send(text("584141234567", "hola"))).json()).messages[0].id;
    const r = await status({ id, status: "failed", code: 131031, title: "Business Account locked" });
    assert.equal(r.status, 200);
    assert.equal(received.length, 1);
    assert.equal(received[0].signature, "sha256=" + createHmac("sha256", SECRET).update(received[0].body).digest("hex"));
    const value = JSON.parse(received[0].body).entry[0].changes[0].value;
    assert.equal(value.metadata.phone_number_id, PN);
    assert.equal(value.statuses[0].id, id);
    assert.equal(value.statuses[0].status, "failed");
    assert.deepEqual(value.statuses[0].errors, [{ code: 131031, title: "Business Account locked" }]);
    await status({ id, status: "read" });
    assert.equal(JSON.parse(received[1].body).entry[0].changes[0].value.statuses[0].errors, undefined);
  });

  it("__status valida lo que recibe", async () => {
    assert.equal((await status({ status: "read" })).status, 400);
    assert.equal((await status({ id: "wamid.X", status: "inventado" })).status, 400);
  });

  it("sin webhook ni secreto no puede emitir entrantes (409)", async () => {
    const bare = await startSimulator({ port: 0, webhookUrl: null, appSecret: null });
    const r = await fetch(`http://127.0.0.1:${bare.port}/__inbound`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ phoneNumberId: PN, from: "584141234567", text: "x" }) });
    assert.equal(r.status, 409);
    await bare.close();
  });
});
