#!/usr/bin/env node
// Servidor de apoyo de scripts/test-agent-update.ps1 (Gate 11). Solo para pruebas.
//
//   node scripts/update-test-proxy.mjs --dir <carpeta> --port 3998 --api http://localhost:3001
//
// - GET /dl/<archivo>          sirve un archivo de <carpeta> (los ejecutables que se publican).
//   Con GET /__serve?name=<archivo>&as=<otro> se hace que /dl/<archivo> sirva el contenido de <otro>
//   (para probar un binario cuyo contenido no coincide con el hash firmado).
// - POST /__sync/block|unblock  corta (503) o reanuda /v1/sync/*: así se deja lotes en la cola del agente.
// - GET  /__heartbeats         los latidos recibidos (JSON), para ver versión, cola y nota.
// - cualquier otra ruta        se reenvía a la API real (el agente la usa como api.url).

import { createServer, request as httpRequest } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const dir = path.resolve(args.dir ?? ".");
const port = Number(args.port ?? 3998);
const api = new URL(args.api ?? "http://localhost:3001");

let blockSync = false;
const heartbeats = [];
const alias = new Map();

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  const json = (code, body) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  if (url.pathname === "/__sync/block" || url.pathname === "/__sync/unblock") {
    blockSync = url.pathname.endsWith("/block");
    return json(200, { blockSync });
  }
  if (url.pathname === "/__heartbeats") return json(200, heartbeats);
  if (url.pathname === "/__serve") {
    alias.set(url.searchParams.get("name"), url.searchParams.get("as"));
    return json(200, { ok: true });
  }
  if (url.pathname.startsWith("/dl/")) {
    const name = path.basename(url.pathname);
    const file = path.join(dir, alias.get(name) ?? name);
    if (!existsSync(file)) return json(404, { message: "no existe" });
    res.writeHead(200, { "content-type": "application/octet-stream" });
    return res.end(readFileSync(file));
  }
  if (blockSync && url.pathname.startsWith("/v1/sync/")) {
    await readBody(req);
    return json(503, { message: "sincronización cortada por la prueba" });
  }

  // Proxy a la API real.
  const body = await readBody(req);
  if (url.pathname === "/v1/agent/heartbeat" && body.length) {
    try {
      heartbeats.push({ at: new Date().toISOString(), ...JSON.parse(body.toString()) });
      if (heartbeats.length > 500) heartbeats.shift();
    } catch {
      /* el cuerpo inválido lo rechazará la API */
    }
  }
  const upstream = httpRequest(
    { host: api.hostname, port: api.port, path: req.url, method: req.method, headers: { ...req.headers, host: api.host } },
    (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    },
  );
  upstream.on("error", (e) => json(502, { message: `la API no responde: ${e.message}` }));
  upstream.end(body);
}).listen(port, "127.0.0.1", () => console.log(`proxy de pruebas en http://127.0.0.1:${port} -> ${api.href}, archivos de ${dir}`));
