#!/usr/bin/env node
// Simulador local de la Cloud API de WhatsApp (Meta), para pruebas y demos SIN credenciales reales.
//
//   node scripts/whatsapp-sim.mjs [--port 3997]
//
// y en la API:
//   WHATSAPP_API_BASE=http://127.0.0.1:3997/v21.0 WHATSAPP_PHONE_NUMBER_ID=SIM_PHONE WHATSAPP_ACCESS_TOKEN=sim-token
//
// Imita lo que importa del envío de plantillas:
//   POST /v21.0/<phone_number_id>/messages   valida la autorización y la forma del cuerpo como lo haría Meta, registra el
//                                            mensaje y devuelve { messages: [{ id }] }
// y añade controles de prueba (no existen en Meta):
//   GET  /__messages           los mensajes recibidos (JSON), con el cuerpo de la plantilla ya armado
//   POST /__reset              borra los mensajes y las fallas programadas
//   POST /__fail               {times, status, code, message, retryAfter}: las próximas `times` peticiones fallan así
//   GET  /__health             responde ok (lo usa Playwright para saber que está listo)
//
// Solo para pruebas: no reenvía nada a ningún lado.

import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export const SIM_TOKEN = "sim-token";
export const SIM_PHONE_ID = "SIM_PHONE";

/** Texto de cada plantilla conocida (para ver el mensaje armado). Una plantilla desconocida responde 132001, como Meta. */
export const SIM_TEMPLATES = {
  erp_bridge_pedido_recibido: "Recibimos tu pedido {{1}} por {{2}}. Te avisaremos cuando llegue al sistema del comercio.",
  erp_bridge_nuevo_pedido: "Nuevo pedido recibido en la tienda. Número de pedido: {{2}}. Cliente: {{1}}. Total del pedido: {{3}}. Revisa el detalle en el panel de administración.",
  erp_bridge_pedido_en_erp: "Tu pedido {{1}} ya está en el sistema del comercio (referencia {{2}}).",
  erp_bridge_pedido_rechazado: "No pudimos procesar tu pedido {{1}}. El comercio se pondrá en contacto contigo.",
  erp_bridge_pedido_error: "Atención: el ERP rechazó un pedido. Número de pedido: {{2}}. Cliente: {{1}}. Motivo del rechazo: {{3}}. Revisa el pedido y reintenta desde el panel de administración.",
  erp_bridge_acceso_aprobado: "Tu acceso a {{1}} fue aprobado. Ya puedes hacer tus pedidos.",
  erp_bridge_agente_sin_conexion: "El agente local de {{1}} no da señales desde hace {{2}} min. El catálogo muestra el último estado válido.",
  erp_bridge_reanudar_chat: "Tienes un mensaje nuevo de {{1}}. Responde a este mensaje para continuar la conversación.",
};

const metaError = (code, message, details) => ({ error: { message, type: "OAuthException", code, error_data: { messaging_product: "whatsapp", details: details ?? message }, fbtrace_id: "SIMTRACE" } });

/** Valida el cuerpo como lo haría Meta. Devuelve null si está bien o { status, body } si no. */
export function validateBody(b) {
  const bad = (message) => ({ status: 400, body: metaError(100, `Invalid parameter: ${message}`) });
  if (!b || typeof b !== "object") return bad("cuerpo");
  if (b.messaging_product !== "whatsapp") return bad("messaging_product debe ser whatsapp");
  if (typeof b.to !== "string" || !/^[1-9][0-9]{7,14}$/.test(b.to)) return { status: 400, body: metaError(131026, "Message undeliverable", `El número «${b.to}» no es válido (solo dígitos, con código de país).`) };
  if (b.type !== "template" || !b.template) return bad("solo se simulan mensajes de plantilla (type=template)");
  const t = b.template;
  if (typeof t.name !== "string" || !/^[a-z0-9_]{1,512}$/.test(t.name)) return bad("template.name");
  if (!t.language || typeof t.language.code !== "string") return bad("template.language.code");
  if (!(t.name in SIM_TEMPLATES)) return { status: 404, body: metaError(132001, "Template name does not exist in the translation", `La plantilla «${t.name}» no existe en el idioma «${t.language.code}».`) };
  const comps = Array.isArray(t.components) ? t.components : [];
  const params = [];
  for (const c of comps) {
    if (c.type !== "body") return bad("solo se simula el componente body");
    for (const p of c.parameters ?? []) {
      if (p.type !== "text" || typeof p.text !== "string" || p.text === "") return { status: 400, body: metaError(132000, "Number of parameters does not match the expected number of params", "Un parámetro de texto vacío o no es de texto.") };
      if (/[\r\n\t]/.test(p.text) || / {5,}/.test(p.text)) return { status: 400, body: metaError(132018, "There's an issue with the parameters in your template", "Los parámetros no pueden llevar saltos de línea, tabuladores ni más de 4 espacios seguidos.") };
      params.push(p.text);
    }
  }
  const expected = new Set([...SIM_TEMPLATES[t.name].matchAll(/\{\{(\d+)\}\}/g)].map((m) => m[1])).size;
  if (params.length !== expected) return { status: 400, body: metaError(132000, "Number of parameters does not match the expected number of params", `La plantilla ${t.name} espera ${expected} parámetros y llegaron ${params.length}.`) };
  return null;
}

export function startSimulator({ port = 3997, host = "127.0.0.1", log = () => {} } = {}) {
  const messages = [];
  let failures = []; // [{ status, code, message, retryAfter, remaining }]
  let seq = 0;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    const readJson = () =>
      new Promise((resolve) => {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString() || "{}"));
          } catch {
            resolve(null);
          }
        });
      });

    if (url.pathname === "/__health") return send(200, { ok: true });
    if (url.pathname === "/__messages") return send(200, messages);
    if (url.pathname === "/__reset" && req.method === "POST") {
      messages.length = 0;
      failures = [];
      return send(200, { ok: true });
    }
    if (url.pathname === "/__fail" && req.method === "POST") {
      const b = (await readJson()) ?? {};
      failures.push({ status: b.status ?? 500, code: b.code ?? 1, message: b.message ?? "Falla simulada", retryAfter: b.retryAfter, remaining: b.times ?? 1 });
      return send(200, { ok: true, pendientes: failures.reduce((n, f) => n + f.remaining, 0) });
    }

    const m = /^\/v[0-9.]+\/([^/]+)\/messages$/.exec(url.pathname);
    if (!m || req.method !== "POST") return send(404, metaError(100, "Unknown path components"));
    const body = await readJson();
    if (req.headers.authorization !== `Bearer ${SIM_TOKEN}`) return send(401, metaError(190, "Invalid OAuth access token - Cannot parse access token"));
    if (m[1] !== SIM_PHONE_ID) return send(400, metaError(100, `Unsupported post request. Object with ID '${m[1]}' does not exist`));
    const planned = failures[0];
    if (planned) {
      if (--planned.remaining <= 0) failures.shift();
      log(`falla simulada ${planned.status}`);
      return send(planned.status, metaError(planned.code, planned.message), planned.retryAfter ? { "retry-after": String(planned.retryAfter) } : {});
    }
    const invalid = validateBody(body);
    if (invalid) return send(invalid.status, invalid.body);

    const params = (body.template.components ?? []).flatMap((c) => (c.parameters ?? []).map((p) => p.text));
    const id = `wamid.SIM${String(++seq).padStart(6, "0")}`;
    messages.push({
      id,
      at: new Date().toISOString(),
      to: `+${body.to}`,
      template: body.template.name,
      language: body.template.language.code,
      params,
      text: SIM_TEMPLATES[body.template.name].replace(/\{\{(\d+)\}\}/g, (_, n) => params[Number(n) - 1] ?? ""),
    });
    log(`mensaje ${id} → +${body.to} (${body.template.name})`);
    return send(200, { messaging_product: "whatsapp", contacts: [{ input: body.to, wa_id: body.to }], messages: [{ id }] });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve({ server, port: server.address().port, messages, close: () => new Promise((r) => server.close(() => r())) }));
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const i = process.argv.indexOf("--port");
  const port = i > 0 ? Number(process.argv[i + 1]) : Number(process.env.WHATSAPP_SIM_PORT ?? 3997);
  const sim = await startSimulator({ port, log: (m) => console.log(`[whatsapp-sim] ${m}`) });
  console.log(`[whatsapp-sim] escuchando en http://127.0.0.1:${sim.port}/v21.0 (token ${SIM_TOKEN}, número ${SIM_PHONE_ID})`);
}
