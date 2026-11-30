import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, it } from "node:test";

const PRELOAD = path.join(import.meta.dirname, "dns-override.cjs");

function run(code, override) {
  return spawnSync(process.execPath, ["--require", PRELOAD, "-e", code], {
    encoding: "utf8",
    env: { ...process.env, ...(override === undefined ? {} : { DNS_OVERRIDE: override }) },
  });
}

const LOOKUP = `const dns = require("node:dns"); dns.lookup("graph.facebook.com", (e, a, f) => console.log(JSON.stringify([e && e.code, a, f])));`;
const LOOKUP_ALL = `const dns = require("node:dns"); dns.lookup("graph.facebook.com", { all: true }, (e, a) => console.log(JSON.stringify([e && e.code, a])));`;

describe("dns-override", () => {
  it("fuerza la IP del nombre indicado, con y sin all", () => {
    assert.equal(run(LOOKUP, "graph.facebook.com=57.144.162.141").stdout.trim(), '[null,"57.144.162.141",4]');
    assert.equal(run(LOOKUP_ALL, "graph.facebook.com=57.144.162.141").stdout.trim(), '[null,[{"address":"57.144.162.141","family":4}]]');
  });

  it("ignora mayúsculas, espacios y entradas inválidas, y admite varios nombres", () => {
    const r = run(LOOKUP, " GRAPH.facebook.com = 1.2.3.4 , otro.com=no-es-ip, =1.1.1.1 ");
    assert.equal(r.stdout.trim(), '[null,"1.2.3.4",4]');
    assert.match(r.stderr, /graph\.facebook\.com=1\.2\.3\.4/);
  });

  it("no toca los demás nombres: localhost sigue resolviéndose normal", () => {
    const r = run(`require("node:dns").lookup("localhost", (e, a) => console.log(e ? "error" : a))`, "graph.facebook.com=1.2.3.4");
    assert.match(r.stdout.trim(), /^(127\.0\.0\.1|::1)$/);
  });

  it("sin DNS_OVERRIDE no cambia nada ni escribe nada", () => {
    const r = run(`console.log(typeof require("node:dns").lookup)`, "");
    assert.equal(r.stdout.trim(), "function");
    assert.equal(r.stderr, "");
  });

  it("fetch usa la IP forzada (la conexión va a la IP, no al DNS)", () => {
    // Un servidor local atiende en 127.0.0.1; el nombre inventado solo existe gracias al parche.
    const code = `
      const http = require("node:http");
      const s = http.createServer((q, r) => r.end("ok:" + q.headers.host)).listen(0, "127.0.0.1", async () => {
        const port = s.address().port;
        const res = await fetch("http://nombre-que-no-existe.invalid:" + port + "/");
        console.log(await res.text());
        s.close();
      });`;
    const r = run(code, "nombre-que-no-existe.invalid=127.0.0.1");
    assert.match(r.stdout.trim(), /^ok:nombre-que-no-existe\.invalid:\d+$/);
  });
});
