// Comprueba el token de WhatsApp (variables de entorno) sin imprimirlo. Fuerza la IP de graph.facebook.com (DNS local bloqueado).
const https = require("node:https");
const TOKEN = process.env.WHATSAPP_ACCESS_TOKEN;
const PHONE = process.env.WHATSAPP_PHONE_NUMBER_ID;
const WABA = process.env.WHATSAPP_WABA_ID;
const IP = process.env.GRAPH_IP; // solo si tu DNS bloquea graph.facebook.com: GRAPH_IP=<IP de nslookup ... 1.1.1.1>

function get(path) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host: "graph.facebook.com", path: `/v25.0${path}`, headers: { authorization: `Bearer ${TOKEN}` }, servername: "graph.facebook.com", timeout: 25000,
        ...(IP ? { lookup: (_h, o, cb) => (o && o.all ? cb(null, [{ address: IP, family: 4 }]) : cb(null, IP, 4)) } : {}) },
      (res) => { let s = ""; res.on("data", (c) => (s += c)); res.on("end", () => resolve(JSON.parse(s || "{}"))); },
    );
    req.on("error", reject);
    req.end();
  });
}

(async () => {
  if (!TOKEN) return console.log("sin WHATSAPP_ACCESS_TOKEN");
  console.log("longitud del token:", TOKEN.length, "| empieza por EAA:", TOKEN.startsWith("EAA"));
  const d = (await get(`/debug_token?input_token=${encodeURIComponent(TOKEN)}`)).data || {};
  console.log("válido:", d.is_valid, "| tipo:", d.type, "| app:", d.application);
  console.log("vence:", d.expires_at ? new Date(d.expires_at * 1000).toISOString() : "nunca", "| permisos:", (d.scopes || []).join(", "));
  const gs = (d.granular_scopes || []).map((g) => `${g.scope}${g.target_ids ? "→" + g.target_ids.join("/") : ""}`);
  console.log("alcance por activo:", gs.join("; ") || "(sin detalle)");
  const p = await get(`/${PHONE}?fields=display_phone_number,verified_name,code_verification_status`);
  console.log("número:", JSON.stringify(p));
  const w = await get(`/${WABA}/message_templates?fields=name,status,language&limit=30`);
  console.log("plantillas:", (w.data || []).filter((t) => t.name.startsWith("erp_bridge")).map((t) => `${t.name}=${t.status}`).join(", ") || JSON.stringify(w).slice(0, 200));
})().catch((e) => console.log("error:", e.message));
