// Envía el hello_world de prueba al teléfono indicado (argumento). El token viene por entorno.
const https = require("node:https");
const IP = process.env.GRAPH_IP; // solo si tu DNS bloquea graph.facebook.com: GRAPH_IP=<IP de nslookup ... 1.1.1.1>
const to = process.argv[2];
const body = JSON.stringify({ messaging_product: "whatsapp", to, type: "template", template: { name: process.argv[3] || "hello_world", language: { code: process.argv[4] || "en_US" } } });
const req = https.request(
  { host: "graph.facebook.com", path: `/v25.0/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, method: "POST", servername: "graph.facebook.com", timeout: 30000,
    headers: { authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) },
    ...(IP ? { lookup: (_h, o, cb) => (o && o.all ? cb(null, [{ address: IP, family: 4 }]) : cb(null, IP, 4)) } : {}) },
  (res) => { let s = ""; res.on("data", (c) => (s += c)); res.on("end", () => console.log(res.statusCode, s.slice(0, 400))); },
);
req.on("error", (e) => console.log("error:", e.message));
req.end(body);
