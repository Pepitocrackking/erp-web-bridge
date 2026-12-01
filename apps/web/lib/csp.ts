/**
 * Content-Security-Policy con nonce por petición (Fase 20.3).
 *
 * `proxy.ts` genera un nonce nuevo en cada petición, lo pone en la CSP y en la cabecera de la petición que lee
 * Next para firmar sus propios scripts. Los scripts solo corren si llevan ese nonce (`'strict-dynamic'` deja que
 * esos scripts de confianza carguen los suyos): un `<script>` inyectado por un XSS no tiene el nonce y no corre.
 *
 * Estilos: se permite `'unsafe-inline'` (decisión de la 20.3). Las alertas (sonner) y los atributos `style` de
 * React inyectan estilos en tiempo de ejecución y no se pueden firmar con nonce; el riesgo de un estilo inyectado
 * es mucho menor que el de un script, que es lo que se protege de verdad.
 */

export const CSP_REPORT_PATH = "/csp-report";

/** Un valor por petición: 16 bytes aleatorios en base64 (entra en la cabecera, así que solo A-Z a-z 0-9 + / =). */
export function makeNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** `https://x` → `wss://x` (Realtime de Supabase). Null si no es una URL http(s). */
export function websocketOrigin(httpUrl: string): string | null {
  let u: URL;
  try {
    u = new URL(httpUrl);
  } catch {
    return null;
  }
  if (u.protocol === "https:") return `wss://${u.host}`;
  if (u.protocol === "http:") return `ws://${u.host}`;
  return null;
}

export interface CspOptions {
  nonce: string;
  /** URL pública de Supabase (`NEXT_PUBLIC_SUPABASE_URL`): la única que el navegador puede llamar además de la app. */
  supabaseUrl: string;
  /** En desarrollo, React necesita `eval` y no hay HTTPS. */
  dev: boolean;
}

export function buildCsp({ nonce, supabaseUrl, dev }: CspOptions): string {
  // El nonce va dentro de comillas simples en una cabecera: nada que pueda cerrarlas o abrir otra directiva.
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(nonce)) throw new Error("Nonce inválido para la CSP");
  const connect = ["'self'"];
  const origin = (() => {
    try {
      return new URL(supabaseUrl).origin;
    } catch {
      return null;
    }
  })();
  if (origin) {
    connect.push(origin);
    const ws = websocketOrigin(origin);
    if (ws) connect.push(ws);
  }
  const directives: string[] = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    // Las fotos de producto son URLs de cualquier sitio que cargue el comercio: se admite https (un <img> no ejecuta nada).
    dev ? "img-src 'self' data: blob: http: https:" : "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src ${connect.join(" ")}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `report-uri ${CSP_REPORT_PATH}`,
  ];
  if (!dev) directives.push("upgrade-insecure-requests");
  return directives.join("; ");
}

/** Con `CSP_REPORT_ONLY=true` la política solo informa (para desplegar sin riesgo y mirar los informes). */
export function cspHeaderName(reportOnly: boolean): string {
  return reportOnly ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";
}

export interface Violation {
  directive: string | null;
  blocked: string | null;
  page: string | null;
  source: string | null;
  line: number | null;
}

const MAX = 200;
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v ? v.slice(0, MAX) : null);
/** Sin parámetros ni fragmento: pueden llevar tokens o datos del usuario. */
const bare = (v: unknown): string | null => {
  const s = text(v);
  return s === null ? null : s.split(/[?#]/)[0]!.slice(0, MAX);
};

/**
 * Lee un informe de infracción de CSP (formato clásico `application/csp-report` o Reporting API) y deja solo lo
 * necesario para depurar, acortado y sin parámetros de URL. Nunca guarda la política original (lleva el nonce).
 */
export function parseViolation(body: unknown): Violation | null {
  const first = Array.isArray(body) ? body[0] : body;
  if (!isRecord(first)) return null;
  if (isRecord(first["csp-report"])) {
    const r = first["csp-report"];
    return {
      directive: text(r["violated-directive"]) ?? text(r["effective-directive"]),
      blocked: bare(r["blocked-uri"]),
      page: bare(r["document-uri"]),
      source: bare(r["source-file"]),
      line: typeof r["line-number"] === "number" ? r["line-number"] : null,
    };
  }
  if (first.type === "csp-violation" && isRecord(first.body)) {
    const r = first.body;
    return {
      directive: text(r.effectiveDirective) ?? text(r.violatedDirective),
      blocked: bare(r.blockedURL),
      page: bare(r.documentURL),
      source: bare(r.sourceFile),
      line: typeof r.lineNumber === "number" ? r.lineNumber : null,
    };
  }
  return null;
}
