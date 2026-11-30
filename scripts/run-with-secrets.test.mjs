import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { lineRedactor, parseArgs, parseEnv, redact, secretValues } from "./run-with-secrets.mjs";

const SCRIPT = path.join(import.meta.dirname, "run-with-secrets.mjs");
const TOKEN = "EAAtoken-super-secreto-123456";

function run(envText, args) {
  const dir = mkdtempSync(path.join(tmpdir(), "rws-"));
  try {
    const file = path.join(dir, "s.env");
    writeFileSync(file, envText);
    return spawnSync(process.execPath, [SCRIPT, "--env", file, "--", ...args], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("run-with-secrets", () => {
  it("parseEnv lee CLAVE=valor, ignora comentarios y quita comillas", () => {
    assert.deepEqual(parseEnv(`# nota\n\nA=1\nB = "dos palabras"\nC='x=y'\nmala línea\n1X=no\n`), { A: "1", B: "dos palabras", C: "x=y" });
  });

  it("redact tapa el secreto y su versión codificada para URL, y no toca valores cortos", () => {
    assert.equal(redact(`token ${TOKEN} y ${encodeURIComponent("a b&c=secretisimo")}`, [TOKEN, "a b&c=secretisimo"]), "token *** y ***");
    assert.equal(redact("hay un 1 y un true", ["1", "true"]), "hay un 1 y un true");
  });

  it("secretValues prefiere las claves que parecen secretos", () => {
    assert.deepEqual(secretValues({ WHATSAPP_PHONE_NUMBER_ID: "1609518158909916", WHATSAPP_ACCESS_TOKEN: TOKEN }), [TOKEN]);
    assert.deepEqual(secretValues({ ID: "123456789" }), ["123456789"]);
  });

  it("lineRedactor tapa por líneas completas aunque el secreto llegue partido", () => {
    const got = [];
    const r = lineRedactor((s) => got.push(s), [TOKEN]);
    r.push("antes EAAtoken-super");
    r.push("-secreto-123456 después\notra línea");
    r.end();
    assert.equal(got.join(""), "antes *** después\notra línea");
  });

  it("parseArgs separa las opciones del comando", () => {
    assert.deepEqual(parseArgs(["--env", "x.env", "--", "node", "-e", "1"]), { envFile: "x.env", command: ["node", "-e", "1"] });
    assert.deepEqual(parseArgs(["--", "ls"]).command, ["ls"]);
  });

  it("el comando recibe el secreto por entorno pero su salida (stdout y stderr) sale tapada", () => {
    const r = run(`WHATSAPP_ACCESS_TOKEN=${TOKEN}\nWHATSAPP_PHONE_NUMBER_ID=1609518158909916\n`, [
      process.execPath, "-e", "console.log('t=' + process.env.WHATSAPP_ACCESS_TOKEN); console.error('e=' + process.env.WHATSAPP_ACCESS_TOKEN); console.log('id=' + process.env.WHATSAPP_PHONE_NUMBER_ID); console.log(process.env.WHATSAPP_ACCESS_TOKEN.length)",
    ]);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, `t=***\nid=1609518158909916\n${TOKEN.length}\n`);
    assert.equal(r.stderr, "e=***\n");
    assert.ok(!r.stdout.includes(TOKEN) && !r.stderr.includes(TOKEN));
  });

  it("pasa el código de salida del comando", () => {
    assert.equal(run(`K_TOKEN=${TOKEN}\n`, [process.execPath, "-e", "process.exit(7)"]).status, 7);
  });

  it("se niega a correr con el texto de ejemplo, sin archivo o sin comando", () => {
    const placeholder = run("WHATSAPP_ACCESS_TOKEN=PEGA_AQUI_EL_TOKEN\n", [process.execPath, "-e", "console.log('no debe correr')"]);
    assert.equal(placeholder.status, 2);
    assert.match(placeholder.stderr, /texto de ejemplo/);
    assert.ok(!placeholder.stdout.includes("no debe correr"));
    const missing = spawnSync(process.execPath, [SCRIPT, "--env", path.join(tmpdir(), "no-existe-rws.env"), "--", "x"], { encoding: "utf8" });
    assert.equal(missing.status, 2);
    assert.equal(spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" }).status, 2);
  });
});
