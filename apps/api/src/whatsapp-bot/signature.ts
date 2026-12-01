import { createHmac, timingSafeEqual } from "node:crypto";

/** Prefijo de la cabecera `X-Hub-Signature-256` de Meta. */
const PREFIX = "sha256=";

/** Firma de un cuerpo como la calcula Meta: HMAC-SHA256 con el secreto de la app, en hexadecimal. */
export function signBody(secret: string, body: Buffer): string {
  return `${PREFIX}${createHmac("sha256", secret).update(body).digest("hex")}`;
}

/**
 * Comprueba la cabecera `X-Hub-Signature-256` contra los BYTES EXACTOS que llegaron (no contra el JSON ya parseado:
 * volver a serializarlo cambiaría espacios o el orden y la firma no coincidiría).
 *
 * Cualquier cosa rara (sin secreto, sin cuerpo, cabecera ausente, repetida, con otro prefijo o mal formada) es
 * «no válida», nunca una excepción. La comparación es en tiempo constante.
 */
export function verifySignature(
  secret: string | null | undefined,
  rawBody: Buffer | undefined,
  header: unknown,
): boolean {
  if (!secret || !rawBody || typeof header !== "string") return false;
  if (!header.startsWith(PREFIX)) return false;
  const given = header.slice(PREFIX.length);
  if (!/^[0-9a-fA-F]{64}$/.test(given)) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  return timingSafeEqual(Buffer.from(given, "hex"), expected);
}
