// Cliente JSON-RPC mínimo de Odoo (/jsonrpc) para las herramientas del sandbox. Solo módulos integrados de Node.

export const ODOO_URL = process.env.ODOO_URL ?? "http://localhost:18069";
export const ODOO_DB = process.env.ODOO_DB ?? "ODOO_DEMO";

async function call(service, method, args) {
  const res = await fetch(`${ODOO_URL}/jsonrpc`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "call", id: Date.now(), params: { service, method, args } }),
  });
  if (!res.ok) throw new Error(`Odoo respondió HTTP ${res.status}`);
  const body = await res.json();
  if (body.error) {
    const d = body.error.data;
    throw new Error(`Odoo: ${d?.message ?? body.error.message}${d?.debug ? `\n${d.debug.split("\n").slice(-6).join("\n")}` : ""}`);
  }
  return body.result;
}

/** Inicia sesión y devuelve un cliente con `call(model, method, args, kwargs)`. */
export async function connect(login = "admin", password = "admin", db = ODOO_DB) {
  const uid = await call("common", "login", [db, login, password]);
  if (!uid) throw new Error(`Odoo: credenciales rechazadas para ${login}`);
  return {
    uid,
    call: (model, method, args = [], kwargs = {}) => call("object", "execute_kw", [db, uid, password, model, method, args, kwargs]),
  };
}

export const version = () => call("common", "version", []);

/** Espera a que Odoo responda (la primera vez tarda). */
export async function waitReady(timeoutMs = 240_000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      await version();
      return;
    } catch (e) {
      if (Date.now() > end) throw new Error(`Odoo no respondió en ${timeoutMs / 1000} s: ${e.message}`);
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}
