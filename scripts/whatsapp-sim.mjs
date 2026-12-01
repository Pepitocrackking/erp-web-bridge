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
//   POST /__status             {id, status: sent|delivered|read|failed, code?, title?, phoneNumberId?, badSignature?}: emite un
//                              estado de entrega firmado hacia el webhook (como lo hace Meta tras un envío)
//   POST /__fail               {times, status, code, message, retryAfter}: las próximas `times` peticiones fallan así
//   GET  /__health             responde ok (lo usa Playwright para saber que está listo)
//
// Solo para pruebas: no reenvía nada a ningún lado.

import { createHmac } from "node:crypto";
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
  erp_bridge_conversacion_asesor: "Un cliente necesita que una persona lo atienda por WhatsApp. Cliente: {{1}}. Motivo: {{2}}. Entra a Conversaciones en el panel de administración para atenderlo.",
  erp_bridge_agente_sin_conexion: "El agente local de {{1}} no da señales desde hace {{2}} min. El catálogo muestra el último estado válido.",
  erp_bridge_reanudar_chat: "Tienes un mensaje nuevo de {{1}}. Responde a este mensaje para continuar la conversación.",
};

const metaError = (code, message, details) => ({ error: { message, type: "OAuthException", code, error_data: { messaging_product: "whatsapp", details: details ?? message }, fbtrace_id: "SIMTRACE" } });

const metaBad = (message) => ({ status: 400, body: metaError(100, `Invalid parameter: ${message}`) });
const CHARS = (v) => Array.from(v).length;

/** Mensaje de texto libre: solo con la ventana de 24 h abierta (eso lo comprueba el servidor, no el cuerpo). */
export function validateText(b) {
  const body = b.text?.body;
  if (typeof body !== "string" || body.trim() === "") return metaBad("text.body es obligatorio");
  if (CHARS(body) > 4096) return metaBad("text.body admite hasta 4096 caracteres");
  return null;
}

/** Botones (1 a 3) y listas (hasta 10 filas) con los límites de la Cloud API. */
export function validateInteractive(b) {
  const i = b.interactive;
  if (!i || typeof i !== "object") return metaBad("interactive");
  if (typeof i.body?.text !== "string" || i.body.text === "") return metaBad("interactive.body.text es obligatorio");
  if (CHARS(i.body.text) > 1024) return metaBad("interactive.body.text admite hasta 1024 caracteres");
  if (i.type === "button") {
    const buttons = i.action?.buttons;
    if (!Array.isArray(buttons) || buttons.length < 1 || buttons.length > 3) return metaBad("un mensaje con botones lleva de 1 a 3 botones");
    const ids = new Set();
    for (const x of buttons) {
      if (x?.type !== "reply" || typeof x.reply?.id !== "string" || x.reply.id === "" || x.reply.id.length > 256) return metaBad("button.reply.id");
      if (typeof x.reply.title !== "string" || x.reply.title === "" || CHARS(x.reply.title) > 20) return metaBad("button.reply.title admite de 1 a 20 caracteres");
      ids.add(x.reply.id);
    }
    if (ids.size !== buttons.length) return metaBad("los botones no pueden repetir id");
    return null;
  }
  if (i.type === "list") {
    const a = i.action;
    if (typeof a?.button !== "string" || a.button === "" || CHARS(a.button) > 20) return metaBad("action.button admite de 1 a 20 caracteres");
    const rows = (a.sections ?? []).flatMap((sec) => sec?.rows ?? []);
    if (!Array.isArray(a.sections) || rows.length < 1 || rows.length > 10) return metaBad("una lista lleva de 1 a 10 filas");
    const ids = new Set();
    for (const r of rows) {
      if (typeof r?.id !== "string" || r.id === "" || r.id.length > 200) return metaBad("row.id");
      if (typeof r.title !== "string" || r.title === "" || CHARS(r.title) > 24) return metaBad("row.title admite de 1 a 24 caracteres");
      if (r.description !== undefined && (typeof r.description !== "string" || CHARS(r.description) > 72)) return metaBad("row.description admite hasta 72 caracteres");
      ids.add(r.id);
    }
    if (ids.size !== rows.length) return metaBad("las filas no pueden repetir id");
    return null;
  }
  return metaBad("interactive.type debe ser button o list");
}

/** Valida el cuerpo como lo haría Meta. Devuelve null si está bien o { status, body } si no. */
export function validateBody(b) {
  const bad = (message) => ({ status: 400, body: metaError(100, `Invalid parameter: ${message}`) });
  if (!b || typeof b !== "object") return bad("cuerpo");
  if (b.messaging_product !== "whatsapp") return bad("messaging_product debe ser whatsapp");
  if (typeof b.to !== "string" || !/^[1-9][0-9]{7,14}$/.test(b.to)) return { status: 400, body: metaError(131026, "Message undeliverable", `El número «${b.to}» no es válido (solo dígitos, con código de país).`) };
  if (b.type === "text") return validateText(b);
  if (b.type === "interactive") return validateInteractive(b);
  if (b.type !== "template" || !b.template) return bad("type debe ser template, text o interactive");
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

/**
 * `webhookUrl` y `appSecret` (o SIM_WEBHOOK_URL y SIM_APP_SECRET) permiten emitir mensajes ENTRANTES firmados hacia la
 * API (`POST /__inbound`), como lo hace Meta. Sin ellos el simulador solo recibe envíos.
 */
export function startSimulator({
  port = 3997,
  host = "127.0.0.1",
  log = () => {},
  webhookUrl = process.env.SIM_WEBHOOK_URL ?? null,
  appSecret = process.env.SIM_APP_SECRET ?? null,
} = {}) {
  const messages = [];
  /** Último mensaje que cada teléfono (solo dígitos) le escribió al negocio: abre la ventana de 24 h. */
  const inboundAt = new Map();
  let inboundSeq = 0;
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
      inboundAt.clear();
      return send(200, { ok: true });
    }
    // Pone la ventana de 24 h de un teléfono como si su último mensaje fuera de hace `hoursAgo` horas (o la cierra del todo con null).
    if (url.pathname === "/__window" && req.method === "POST") {
      const b = (await readJson()) ?? {};
      const digits = String(b.phone ?? "").replace(/^\+/, "");
      if (!/^[1-9][0-9]{7,14}$/.test(digits)) return send(400, { error: "phone inválido" });
      if (b.hoursAgo === null) inboundAt.delete(digits);
      else inboundAt.set(digits, Date.now() - Number(b.hoursAgo ?? 0) * 3_600_000);
      return send(200, { ok: true });
    }
    // Emite un mensaje entrante firmado hacia el webhook de la API. Cuerpo: { phoneNumberId, from, text | button | list, name?, at? }.
    if (url.pathname === "/__inbound" && req.method === "POST") {
      const b = (await readJson()) ?? {};
      if (!webhookUrl || !appSecret) return send(409, { error: "Sin SIM_WEBHOOK_URL y SIM_APP_SECRET el simulador no puede emitir mensajes entrantes" });
      const from = String(b.from ?? "").replace(/^\+/, "");
      if (!/^[1-9][0-9]{7,14}$/.test(from)) return send(400, { error: "from inválido" });
      if (!/^[0-9]{5,30}$/.test(String(b.phoneNumberId ?? ""))) return send(400, { error: "phoneNumberId inválido" });
      const wamid = typeof b.id === "string" && b.id ? b.id : `wamid.SIMIN${String(++inboundSeq).padStart(6, "0")}.${Date.now()}`;
      const at = b.at ? Math.floor(new Date(b.at).getTime() / 1000) : Math.floor(Date.now() / 1000);
      const msg = { from, id: wamid, timestamp: String(at) };
      if (typeof b.text === "string") Object.assign(msg, { type: "text", text: { body: b.text } });
      else if (b.button) Object.assign(msg, { type: "interactive", interactive: { type: "button_reply", button_reply: { id: String(b.button.id), title: String(b.button.title ?? b.button.id) } } });
      else if (b.list) Object.assign(msg, { type: "interactive", interactive: { type: "list_reply", list_reply: { id: String(b.list.id), title: String(b.list.title ?? b.list.id) } } });
      else return send(400, { error: "falta text, button o list" });
      const payload = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ id: "SIM_WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550000000", phone_number_id: String(b.phoneNumberId) }, contacts: [{ profile: { name: b.name ?? "Cliente simulado" }, wa_id: from }], messages: [msg] } }] }],
      });
      const signature = "sha256=" + createHmac("sha256", appSecret).update(payload).digest("hex");
      inboundAt.set(from, at * 1000);
      let r;
      try {
        r = await fetch(webhookUrl, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": b.badSignature ? "sha256=" + "0".repeat(64) : signature }, body: payload });
      } catch (e) {
        return send(502, { error: `No se pudo llamar al webhook: ${e.message}` });
      }
      log(`entrante ${wamid} de +${from} → webhook ${r.status}`);
      return send(200, { id: wamid, webhookStatus: r.status, webhookBody: await r.text().catch(() => "") });
    }
    // Emite un estado de entrega firmado del mensaje `id` (el wamid que devolvió el envío).
    if (url.pathname === "/__status" && req.method === "POST") {
      const b = (await readJson()) ?? {};
      if (!webhookUrl || !appSecret) return send(409, { error: "Sin SIM_WEBHOOK_URL y SIM_APP_SECRET el simulador no puede emitir estados" });
      if (typeof b.id !== "string" || !b.id) return send(400, { error: "falta id" });
      if (!["sent", "delivered", "read", "failed"].includes(b.status)) return send(400, { error: "status inválido" });
      const known = messages.find((x) => x.id === b.id);
      const phoneNumberId = String(b.phoneNumberId ?? known?.phoneNumberId ?? SIM_PHONE_ID);
      const to = String(known?.to ?? b.to ?? "+15550000000").replace(/^\+/, "");
      const st = { id: b.id, status: b.status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: to };
      if (b.status === "failed") st.errors = [{ code: Number(b.code ?? 131026), title: String(b.title ?? "Message undeliverable") }];
      const payload = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [{ id: "SIM_WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550000000", phone_number_id: phoneNumberId }, statuses: [st] } }] }],
      });
      const signature = "sha256=" + createHmac("sha256", appSecret).update(payload).digest("hex");
      let r;
      try {
        r = await fetch(webhookUrl, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": b.badSignature ? "sha256=" + "0".repeat(64) : signature }, body: payload });
      } catch (e) {
        return send(502, { error: `No se pudo llamar al webhook: ${e.message}` });
      }
      log(`estado ${b.status} de ${b.id} → webhook ${r.status}`);
      return send(200, { webhookStatus: r.status });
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
    if (m[1] !== SIM_PHONE_ID && !/^[0-9]{5,30}$/.test(m[1])) return send(400, metaError(100, `Unsupported post request. Object with ID '${m[1]}' does not exist`));
    const planned = failures[0];
    if (planned) {
      if (--planned.remaining <= 0) failures.shift();
      log(`falla simulada ${planned.status}`);
      return send(planned.status, metaError(planned.code, planned.message), planned.retryAfter ? { "retry-after": String(planned.retryAfter) } : {});
    }
    const invalid = validateBody(body);
    if (invalid) return send(invalid.status, invalid.body);

    if (body.type !== "template") {
      // Fuera de las 24 h solo se admiten plantillas (error 131047 de Meta).
      const last = inboundAt.get(body.to);
      if (last === undefined || Date.now() - last >= 24 * 3_600_000) {
        return send(400, metaError(131047, "Re-engagement message", "Han pasado más de 24 horas desde la última respuesta del usuario: solo se puede enviar una plantilla."));
      }
      const idFree = `wamid.SIM${String(++seq).padStart(6, "0")}`;
      const text = body.type === "text" ? body.text.body : body.interactive.body.text;
      messages.push({
        id: idFree,
        at: new Date().toISOString(),
        to: `+${body.to}`,
        phoneNumberId: m[1],
        type: body.type === "text" ? "text" : `interactive:${body.interactive.type}`,
        text,
        interactive: body.type === "interactive" ? body.interactive : undefined,
      });
      log(`mensaje ${idFree} → +${body.to} (${body.type})`);
      return send(200, { messaging_product: "whatsapp", contacts: [{ input: body.to, wa_id: body.to }], messages: [{ id: idFree }] });
    }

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
