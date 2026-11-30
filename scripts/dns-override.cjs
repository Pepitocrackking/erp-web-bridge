// Fuerza la dirección IP de unos nombres SOLO dentro de un proceso de Node, sin tocar el DNS del sistema.
//
//   DNS_OVERRIDE="graph.facebook.com=57.144.162.141" node --require ./scripts/dns-override.cjs apps/api/dist/main.js
//
// Úsalo cuando el DNS de tu red o de tu VPN bloquea un nombre (devuelve 0.0.0.0) y no quieres cambiar el DNS de toda la
// computadora. Varios nombres se separan con comas. Solo afecta a las conexiones que abre ese proceso de Node (incluido
// `fetch`). No cambia la verificación TLS: el certificado se sigue validando contra el NOMBRE, no contra la IP.
// Averigua la IP con: nslookup graph.facebook.com 1.1.1.1

const dns = require("node:dns");

const overrides = new Map(
  (process.env.DNS_OVERRIDE || "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => p.split("=").map((s) => s.trim()))
    .filter(([host, ip]) => host && /^(\d{1,3}\.){3}\d{1,3}$/.test(ip || ""))
    .map(([host, ip]) => [host.toLowerCase(), ip]),
);

if (overrides.size > 0) {
  const original = dns.lookup;
  dns.lookup = function patchedLookup(hostname, options, callback) {
    const cb = typeof options === "function" ? options : callback;
    const opts = typeof options === "function" ? {} : options || {};
    const ip = typeof hostname === "string" ? overrides.get(hostname.toLowerCase()) : undefined;
    if (ip) {
      return process.nextTick(() => (opts.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4)));
    }
    return original.call(dns, hostname, options, callback);
  };
  process.stderr.write(`[dns-override] ${[...overrides].map(([h, ip]) => `${h}=${ip}`).join(", ")}\n`);
}
