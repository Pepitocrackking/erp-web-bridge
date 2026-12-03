import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { crc32, inflateRawSync } from "node:zlib";
import { buildPackage, sha256, zipFiles } from "./build-agent-package.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(join(tmpdir(), "pkg-test-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** Lector de ZIP independiente del escritor: recorre el directorio central y descomprime cada entrada. */
function readZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd >= 0, "falta el final del directorio central");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString("utf8");
    assert.equal(buf.readUInt32LE(lho), 0x04034b50);
    const lnlen = buf.readUInt16LE(lho + 26);
    const lelen = buf.readUInt16LE(lho + 28);
    const raw = buf.subarray(lho + 30 + lnlen + lelen, lho + 30 + lnlen + lelen + csize);
    const data = method === 8 ? inflateRawSync(raw) : raw;
    assert.equal(data.length, usize, `tamaño de ${name}`);
    assert.equal(crc32(data) >>> 0, crc, `crc de ${name}`);
    out.set(name, data);
    p += 46 + nlen + elen + clen;
  }
  return out;
}

describe("zipFiles", () => {
  it("se puede releer con un lector independiente: nombres, contenido, deflate y almacenado", () => {
    const big = Buffer.from("abcdefgh".repeat(5000));
    const tiny = Buffer.from("x");
    const accents = Buffer.from("ñandú — ñ", "utf8");
    const zip = zipFiles([
      { name: "a/grande.txt", data: big },
      { name: "a/chico.txt", data: tiny },
      { name: "a/ñandú.txt", data: accents },
      { name: "a/vacio.txt", data: Buffer.alloc(0) },
    ]);
    const files = readZip(zip);
    assert.deepEqual([...files.keys()], ["a/grande.txt", "a/chico.txt", "a/ñandú.txt", "a/vacio.txt"]);
    assert.ok(files.get("a/grande.txt").equals(big));
    assert.ok(files.get("a/chico.txt").equals(tiny));
    assert.ok(files.get("a/ñandú.txt").equals(accents));
    assert.equal(files.get("a/vacio.txt").length, 0);
    assert.ok(zip.length < big.length / 4, "lo repetitivo debe comprimirse");
  });
});

describe("buildPackage", () => {
  const exe = join(tmp, "erp-agent.exe");
  writeFileSync(exe, Buffer.from("MZ-ejecutable-falso-para-la-prueba"));
  const built = buildPackage({ version: "1.2.3", outDir: join(tmp, "out"), exePath: exe });
  const files = readZip(readFileSync(built.zipPath));
  const top = "erp-agent-1.2.3/";

  it("lleva todo dentro de una carpeta con la versión", () => {
    assert.ok([...files.keys()].every((n) => n.startsWith(top)), [...files.keys()].join(","));
    for (const f of ["erp-agent.exe", "install.ps1", "LEEME.txt", "SHA256SUMS", "mappings/mapping.saint.yaml", "mappings/mapping.odoo.yaml", "mappings/mapping.chrystal.yaml"]) {
      assert.ok(files.has(top + f), `falta ${f}`);
    }
  });

  it("SHA256SUMS lista cada archivo (menos a sí mismo) con su suma real, en orden", () => {
    const lines = files.get(top + "SHA256SUMS").toString("utf8").trim().split("\n");
    const listed = lines.map((l) => {
      const m = /^([0-9a-f]{64}) \*(.+)$/.exec(l);
      assert.ok(m, `línea mal formada: ${l}`);
      return [m[2], m[1]];
    });
    const names = listed.map(([n]) => n);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
    assert.ok(!names.includes("SHA256SUMS"));
    assert.equal(names.length, files.size - 1);
    for (const [name, hash] of listed) assert.equal(sha256(files.get(top + name)), hash, name);
  });

  it("devuelve la suma del zip y coincide con el archivo escrito", () => {
    assert.equal(built.zipSha256, sha256(readFileSync(built.zipPath)));
    assert.match(built.zipSha256, /^[0-9a-f]{64}$/);
  });

  it("incluye el install.ps1 del repositorio y un LEEME con la versión y sin secretos de ejemplo", () => {
    assert.ok(files.get(top + "install.ps1").equals(readFileSync(join(root, "scripts/agent-package/install.ps1"))));
    const leeme = files.get(top + "LEEME.txt").toString("utf8");
    assert.match(leeme, /version 1\.2\.3/);
    assert.match(leeme, /Get-FileHash/);
    assert.match(leeme, /-CheckOnly/);
    assert.match(leeme, /-Uninstall/);
    assert.ok(!/api[_-]?key\s*[:=]\s*\S{8,}/i.test(leeme));
  });

  it("rechaza una versión inválida", () => {
    for (const v of ["", "1.2", "latest", "1.2.3; rm -rf"]) {
      assert.throws(() => buildPackage({ version: v, outDir: join(tmp, "x"), exePath: exe }), /versión inválida/);
    }
  });

  it("es reproducible con SOURCE_DATE_EPOCH", () => {
    process.env.SOURCE_DATE_EPOCH = "1767225600";
    try {
      const a = buildPackage({ version: "1.2.3", outDir: join(tmp, "r1"), exePath: exe });
      const b = buildPackage({ version: "1.2.3", outDir: join(tmp, "r2"), exePath: exe });
      assert.equal(a.zipSha256, b.zipSha256);
    } finally {
      delete process.env.SOURCE_DATE_EPOCH;
    }
  });

  it("Windows lo descomprime de verdad (Expand-Archive) y las sumas coinciden", { skip: process.platform !== "win32" }, () => {
    const dest = join(tmp, "expandido");
    execFileSync("powershell", ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${built.zipPath}' -DestinationPath '${dest}'`]);
    const base = join(dest, "erp-agent-1.2.3");
    assert.ok(existsSync(join(base, "erp-agent.exe")));
    for (const line of readFileSync(join(base, "SHA256SUMS"), "utf8").trim().split("\n")) {
      const [, hash, name] = /^([0-9a-f]{64}) \*(.+)$/.exec(line);
      assert.equal(sha256(readFileSync(join(base, ...name.split("/")))), hash, name);
    }
  });
});

describe("install.ps1 y el asistente están de acuerdo", () => {
  const ps = readFileSync(join(root, "scripts/agent-package/install.ps1"), "utf8");
  const go = readFileSync(join(root, "packages/erp-agent/cmd/erp-agent/setup.go"), "utf8");

  it("cada opción que el script le pasa al asistente existe en el código de Go", () => {
    const goFlags = new Set([...go.matchAll(/fs\.\w+\((?:&\w+(?:\.\w+)?, )?"([a-z-]+)"/g)].map((m) => m[1]));
    const passed = new Set([...ps.matchAll(/'(-[a-z][a-z-]*)'/g)].map((m) => m[1].slice(1)));
    assert.ok(passed.size >= 15, `se esperaban muchas opciones, salieron ${passed.size}`);
    for (const f of passed) assert.ok(goFlags.has(f), `install.ps1 pasa -${f} y setup.go no lo define`);
  });

  it("lleva BOM UTF-8: Windows PowerShell 5.1 lee un .ps1 sin BOM como ANSI y rompe los acentos", () => {
    const raw = readFileSync(join(root, "scripts/agent-package/install.ps1"));
    assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  });

  it("no tiene parámetros para la clave ni la contraseña (no deben viajar por la línea de comandos)", () => {
    const params = ps.slice(ps.indexOf("param("), ps.indexOf(")\n\n$ErrorActionPreference"));
    assert.ok(!/api[-_]?key|password|contrase/i.test(params));
  });

  it("verifica SHA256SUMS antes de ejecutar el asistente", () => {
    assert.ok(ps.indexOf("SHA256SUMS") < ps.indexOf("& $exe @flags"));
    assert.match(ps, /Get-FileHash -Algorithm SHA256/);
  });
});
