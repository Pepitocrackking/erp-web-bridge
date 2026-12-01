import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { generateKey, hashKey, parseArgs, parseGrace } from "./agent-key.mjs";

describe("agent-key", () => {
  it("genera claves distintas, con prefijo y de largo razonable, y el hash es el SHA-256 que guarda la API", () => {
    const a = generateKey();
    const b = generateKey();
    assert.notEqual(a, b);
    assert.match(a, /^erp_[A-Za-z0-9_-]{43}$/);
    assert.ok(a.length < 256);
    assert.equal(hashKey("abc"), createHash("sha256").update("abc").digest("hex"));
    assert.match(hashKey(a), /^[0-9a-f]{64}$/);
  });

  it("parseGrace entiende unidades, acepta 0 y rechaza lo ambiguo o excesivo", () => {
    assert.equal(parseGrace("0"), 0);
    assert.equal(parseGrace("90s"), 90);
    assert.equal(parseGrace("30m"), 1800);
    assert.equal(parseGrace("24h"), 86400);
    assert.equal(parseGrace("7d"), 604800);
    assert.equal(parseGrace("30d"), 2592000);
    for (const bad of ["31d", "24", "-1h", "1.5h", "abc", "", "10x", "999999d"]) {
      assert.throws(() => parseGrace(bad), undefined, bad);
    }
  });

  it("parseArgs lee valores y banderas, y rechaza lo desconocido (una errata no rota otra clave)", () => {
    assert.deepEqual(parseArgs(["--org", "tienda", "--grace", "2d", "--force"]), {
      _: [],
      org: "tienda",
      grace: "2d",
      force: true,
    });
    assert.throws(() => parseArgs(["--organizacion", "x"]), /desconocida/);
    assert.throws(() => parseArgs(["--org"]), /falta el valor/);
    assert.throws(() => parseArgs(["--org", "--force"]), /falta el valor/);
  });
});
