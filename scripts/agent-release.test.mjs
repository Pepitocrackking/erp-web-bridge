import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, verify } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildRelease, generateKeys, publicKeyOf, signatureMessage } from "./agent-release.mjs";

// Vector compartido con shared-types (agent-release.spec.ts) y con el agente Go (internal/update).
const SEED = Buffer.alloc(32, 7);
const PKCS8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), SEED]);
const VECTOR_PEM = createPrivateKey({ key: PKCS8, format: "der", type: "pkcs8" }).export({
  format: "pem",
  type: "pkcs8",
});
const VECTOR_PUB = "6kpsY+KcUgq+9VB7Ey7F+ZVHdq6+vnuSQh7qaRRG0iw=";
const VECTOR_SIG =
  "5vkaC4GIx3PyGfYuRM69aPPbr2YpzRj11mDbFMXmDOzfSoQiPW/lYXjGo7ZMR+x9SDT68dX0Dp1lX44TzayUDg==";

const pubKey = () =>
  createPublicKey({
    key: Buffer.concat([
      Buffer.from("302a300506032b6570032100", "hex"),
      Buffer.from(VECTOR_PUB, "base64"),
    ]),
    format: "der",
    type: "spki",
  });

describe("agent-release", () => {
  it("el mensaje firmado tiene el formato exacto", () => {
    assert.equal(
      signatureMessage({
        version: "2.0.0",
        platform: "windows-amd64",
        sha256: "ab".repeat(32),
        sizeBytes: 1234,
      }),
      `erp-agent-release/v1\n2.0.0\nwindows-amd64\n${"ab".repeat(32)}\n1234\n`,
    );
  });

  it("la clave del vector da la pública y la firma esperadas", () => {
    assert.equal(publicKeyOf(VECTOR_PEM), VECTOR_PUB);
    const fixed = `erp-agent-release/v1\n2.0.0\nwindows-amd64\n${"ab".repeat(32)}\n1234\n`;
    assert.equal(verify(null, Buffer.from(fixed), pubKey(), Buffer.from(VECTOR_SIG, "base64")), true);
  });

  it("buildRelease firma el mensaje de su propio hash y tamaño", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rel-"));
    try {
      const exe = path.join(dir, "a.exe");
      writeFileSync(exe, Buffer.alloc(1234, 1));
      const r = buildRelease({
        exePath: exe,
        version: "2.0.0",
        url: "https://x.example.com/a.exe",
        privatePem: VECTOR_PEM,
      });
      const msg = signatureMessage({
        version: r.version,
        platform: r.platform,
        sha256: r.sha256,
        sizeBytes: r.size_bytes,
      });
      assert.equal(verify(null, Buffer.from(msg), pubKey(), Buffer.from(r.signature, "base64")), true);
      assert.equal(r.size_bytes, 1234);
      assert.match(r.sha256, /^[0-9a-f]{64}$/);
      assert.equal(Buffer.from(r.signature, "base64").length, 64);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("genera claves nuevas distintas y consistentes", () => {
    const a = generateKeys();
    const b = generateKeys();
    assert.notEqual(a.publicBase64, b.publicBase64);
    assert.equal(publicKeyOf(a.privatePem), a.publicBase64);
    assert.equal(Buffer.from(a.publicBase64, "base64").length, 32);
  });

  it("rechaza versión, plataforma, URL y archivo no válidos", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "rel-"));
    try {
      const exe = path.join(dir, "a.exe");
      writeFileSync(exe, "x");
      const base = {
        exePath: exe,
        version: "1.0.0",
        url: "https://x.example.com/a.exe",
        privatePem: VECTOR_PEM,
      };
      assert.doesNotThrow(() => buildRelease(base));
      assert.doesNotThrow(() => buildRelease({ ...base, url: "http://localhost:8080/a.exe" }));
      assert.throws(() => buildRelease({ ...base, version: "v1" }), /versión/);
      assert.throws(() => buildRelease({ ...base, platform: "../x" }), /plataforma/);
      assert.throws(() => buildRelease({ ...base, url: "http://remoto.example.com/a.exe" }), /https/);
      assert.throws(() => buildRelease({ ...base, url: "ftp://x/a.exe" }), /https/);
      writeFileSync(exe, "");
      assert.throws(() => buildRelease(base), /tamaño/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
