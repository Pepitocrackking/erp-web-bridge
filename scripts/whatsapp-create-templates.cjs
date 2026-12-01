// Crea las plantillas de los avisos en la cuenta de WhatsApp de prueba. El token llega por entorno (WA_TOKEN); no se guarda.
const { NOTIFICATION_TEMPLATES, CHAT_REOPEN_TEMPLATE } = require("../packages/shared-types/dist/notifications.js");
const https = require("node:https");

const WABA = process.env.WA_WABA;
const TOKEN = process.env.WA_TOKEN;
const EXAMPLES = { pedido: "A1B2C3D4", total: "$ 12,30", cliente: "Bodega Uno", referencia: "PW0000042", motivo: "SKU inexistente", comercio: "Mi Comercio", minutos: "10" };

function call(method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request(
      { host: "graph.facebook.com", path: `/v25.0${path}`, method, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...(data ? { "content-length": Buffer.byteLength(data) } : {}) },
        ...(process.env.GRAPH_IP ? { lookup: (_h, o, cb) => (o && o.all ? cb(null, [{ address: process.env.GRAPH_IP, family: 4 }]) : cb(null, process.env.GRAPH_IP, 4)) } : {}), servername: "graph.facebook.com", timeout: 30000 },
      (res) => { let s = ""; res.on("data", (c) => (s += c)); res.on("end", () => resolve({ status: res.statusCode, body: s })); },
    );
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  }).then((r) => ({ status: r.status, json: JSON.parse(r.body || "{}") }));
}

(async () => {
  const existing = await call("GET", `/${WABA}/message_templates?fields=name,language,status&limit=100`);
  const have = new Set((existing.json.data || []).map((t) => `${t.name}/${t.language}`));
  for (const t of [...NOTIFICATION_TEMPLATES, CHAT_REOPEN_TEMPLATE]) {
    if (have.has(`${t.defaultName}/${t.defaultLanguage}`)) {
      console.log(`= ${t.defaultName}: ya existe`);
      continue;
    }
    const sample = t.params.map((p) => EXAMPLES[p] || "ejemplo");
    const r = await call("POST", `/${WABA}/message_templates`, {
      name: t.defaultName,
      language: t.defaultLanguage,
      category: "UTILITY",
      components: [{ type: "BODY", text: t.body, example: { body_text: [sample] } }],
    });
    console.log(`${r.status === 200 ? "+" : "!"} ${t.defaultName}: ${r.status} ${JSON.stringify(r.json).slice(0, 220)}`);
  }
})().catch((e) => { console.error("error:", e.message); process.exit(1); });
