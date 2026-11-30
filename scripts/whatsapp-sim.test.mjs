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
