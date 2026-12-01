import { createHmac } from "node:crypto";
import { signBody, verifySignature } from "./signature";

const SECRET = "app-secret-de-prueba";
const BODY = Buffer.from(JSON.stringify({ object: "whatsapp_business_account", entry: [] }));

describe("verifySignature (X-Hub-Signature-256)", () => {
  it("acepta la firma correcta del cuerpo exacto", () => {
    expect(verifySignature(SECRET, BODY, signBody(SECRET, BODY))).toBe(true);
  });

  it("coincide con el HMAC-SHA256 en hexadecimal con el prefijo sha256=", () => {
    const expected = `sha256=${createHmac("sha256", SECRET).update(BODY).digest("hex")}`;
    expect(signBody(SECRET, BODY)).toBe(expected);
  });

  it("rechaza un cuerpo alterado un solo byte", () => {
    const sig = signBody(SECRET, BODY);
    const tampered = Buffer.from(BODY);
    tampered[tampered.length - 2] ^= 1;
    expect(verifySignature(SECRET, tampered, sig)).toBe(false);
  });

  it("rechaza una firma hecha con otro secreto", () => {
    expect(verifySignature(SECRET, BODY, signBody("otro-secreto", BODY))).toBe(false);
  });

  it.each([
    ["ausente", undefined],
    ["vacía", ""],
    ["sin prefijo", createHmac("sha256", SECRET).update(BODY).digest("hex")],
    ["prefijo de otro algoritmo", `sha1=${createHmac("sha1", SECRET).update(BODY).digest("hex")}`],
    ["no hexadecimal", `sha256=${"zz".repeat(32)}`],
    ["demasiado corta", "sha256=abcd"],
    ["demasiado larga", `${signBody(SECRET, BODY)}00`],
    ["una lista de cabeceras", ["a", "b"]],
  ] as [string, unknown][])("rechaza una firma %s", (_name, header) => {
    expect(verifySignature(SECRET, BODY, header)).toBe(false);
  });

  it("sin secreto configurado no valida nada (ni siquiera una firma hecha con secreto vacío)", () => {
    expect(verifySignature(null, BODY, signBody("", BODY))).toBe(false);
    expect(verifySignature("", BODY, signBody("", BODY))).toBe(false);
  });

  it("sin cuerpo crudo no hay firma que comprobar", () => {
    expect(verifySignature(SECRET, undefined, signBody(SECRET, BODY))).toBe(false);
  });

  it("acepta mayúsculas en el hexadecimal (Meta envía minúsculas, pero es el mismo valor)", () => {
    const sig = signBody(SECRET, BODY);
    expect(verifySignature(SECRET, BODY, `sha256=${sig.slice(7).toUpperCase()}`)).toBe(true);
  });
});
