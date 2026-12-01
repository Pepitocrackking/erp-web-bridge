import { parseViolation } from "../../lib/csp";

/**
 * Recibe los informes de infracción de la CSP (Fase 20.3) y los deja en el registro del servidor, acortados y sin
 * parámetros de URL. No guarda nada más ni responde con datos. Abierto a cualquiera (el navegador lo llama solo),
 * así que el cuerpo se limita y lo que no sea un informe se descarta.
 */
const MAX_BYTES = 8 * 1024;

export async function POST(request: Request): Promise<Response> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) return new Response(null, { status: 413 });
  let raw: string;
  try {
    raw = (await request.text()).slice(0, MAX_BYTES);
  } catch {
    return new Response(null, { status: 400 });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 204 });
  }
  const violation = parseViolation(body);
  if (violation) console.warn("[csp] infracción", JSON.stringify(violation));
  return new Response(null, { status: 204 });
}
