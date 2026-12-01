import { buildCsp, cspHeaderName, makeNonce, parseViolation, websocketOrigin } from "../lib/csp";

const SUPABASE = "https://abcd1234.supabase.co";

function directive(csp: string, name: string): string[] {
  const d = csp
    .split(";")
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${name} `) || p === name);
  return d ? d.split(/\s+/).slice(1) : [];
}

describe("makeNonce", () => {
  it("es distinto en cada petición, base64 y con suficiente entropía", () => {
    const seen = new Set(Array.from({ length: 50 }, () => makeNonce()));
    expect(seen.size).toBe(50);
    for (const n of seen) expect(n).toMatch(/^[A-Za-z0-9+/]{22,}={0,2}$/);
  });
});

describe("websocketOrigin", () => {
  it("https pasa a wss, http a ws, y lo inválido es null", () => {
    expect(websocketOrigin("https://abcd.supabase.co")).toBe("wss://abcd.supabase.co");
    expect(websocketOrigin("http://127.0.0.1:54321")).toBe("ws://127.0.0.1:54321");
    expect(websocketOrigin("no es una url")).toBeNull();
    expect(websocketOrigin("ftp://x.test")).toBeNull();
  });
});

describe("buildCsp (producción)", () => {
  const csp = buildCsp({ nonce: "NONCE123", supabaseUrl: SUPABASE, dev: false });

  it("los scripts solo se ejecutan con el nonce de la petición (sin unsafe-inline ni unsafe-eval)", () => {
    const s = directive(csp, "script-src");
    expect(s).toContain("'nonce-NONCE123'");
    expect(s).toContain("'strict-dynamic'");
    expect(s).toContain("'self'");
    expect(s).not.toContain("'unsafe-inline'");
    expect(s).not.toContain("'unsafe-eval'");
  });

  it("restringe lo demás: nada de plugins, base, formularios ni marcos ajenos", () => {
    expect(directive(csp, "default-src")).toEqual(["'self'"]);
    expect(directive(csp, "object-src")).toEqual(["'none'"]);
    expect(directive(csp, "base-uri")).toEqual(["'self'"]);
    expect(directive(csp, "form-action")).toEqual(["'self'"]);
    expect(directive(csp, "frame-ancestors")).toEqual(["'none'"]);
    expect(csp).toContain("upgrade-insecure-requests");
  });

  it("permite hablar con Supabase por https y por websocket (Realtime), y con nadie más", () => {
    expect(directive(csp, "connect-src")).toEqual([
      "'self'",
      SUPABASE,
      "wss://abcd1234.supabase.co",
    ]);
  });

  it("la PWA: service worker, manifiesto, imágenes y fuentes propias", () => {
    expect(directive(csp, "worker-src")).toEqual(["'self'"]);
    expect(directive(csp, "manifest-src")).toEqual(["'self'"]);
    expect(directive(csp, "img-src")).toEqual(["'self'", "data:", "blob:", "https:"]);
    expect(directive(csp, "font-src")).toEqual(["'self'", "data:"]);
  });

  it("informa de las infracciones al endpoint propio", () => {
    expect(csp).toContain("report-uri /csp-report");
  });

  it("el nonce no puede colar otra directiva", () => {
    expect(() =>
      buildCsp({ nonce: "x'; script-src *", supabaseUrl: SUPABASE, dev: false }),
    ).toThrow();
    expect(() => buildCsp({ nonce: "", supabaseUrl: SUPABASE, dev: false })).toThrow();
  });
});

describe("buildCsp (desarrollo)", () => {
  it("permite eval solo en desarrollo (React lo usa para las trazas) y no fuerza https", () => {
    const csp = buildCsp({ nonce: "N", supabaseUrl: "http://127.0.0.1:54321", dev: true });
    expect(directive(csp, "script-src")).toContain("'unsafe-eval'");
    expect(csp).not.toContain("upgrade-insecure-requests");
    expect(directive(csp, "connect-src")).toContain("ws://127.0.0.1:54321");
  });
});

describe("cspHeaderName", () => {
  it("por defecto bloquea; con CSP_REPORT_ONLY solo informa", () => {
    expect(cspHeaderName(false)).toBe("Content-Security-Policy");
    expect(cspHeaderName(true)).toBe("Content-Security-Policy-Report-Only");
  });
});

describe("parseViolation", () => {
  it("lee el formato clásico (application/csp-report) y deja solo lo útil, acortado", () => {
    const v = parseViolation({
      "csp-report": {
        "document-uri": "https://tienda.test/catalogo?token=secreto",
        "violated-directive": "script-src-elem",
        "blocked-uri": "https://evil.test/x.js?k=1",
        "source-file": "https://tienda.test/_next/a.js",
        "line-number": 12,
        "original-policy": "default-src 'self'; script-src 'nonce-SECRETO'",
      },
    });
    expect(v).toEqual({
      directive: "script-src-elem",
      blocked: "https://evil.test/x.js",
      page: "https://tienda.test/catalogo",
      source: "https://tienda.test/_next/a.js",
      line: 12,
    });
    expect(JSON.stringify(v)).not.toContain("SECRETO");
    expect(JSON.stringify(v)).not.toContain("token");
  });

  it("lee el formato nuevo (Reporting API) y descarta lo que no es un informe", () => {
    const v = parseViolation([
      {
        type: "csp-violation",
        body: {
          documentURL: "https://t.test/a",
          effectiveDirective: "img-src",
          blockedURL: "inline",
        },
      },
    ]);
    expect(v).toMatchObject({ directive: "img-src", blocked: "inline", page: "https://t.test/a" });
    expect(parseViolation(null)).toBeNull();
    expect(parseViolation("hola")).toBeNull();
    expect(parseViolation({ otro: 1 })).toBeNull();
    expect(parseViolation([{ type: "network-error" }])).toBeNull();
  });

  it("acota la longitud de lo que guarda", () => {
    const v = parseViolation({
      "csp-report": { "blocked-uri": "https://x.test/" + "a".repeat(5000) },
    });
    expect(v!.blocked!.length).toBeLessThanOrEqual(200);
  });
});
