import {
  ACTIVITY_COOKIE,
  HEARTBEAT_MS,
  checkActivity,
  countdownText,
  idleStatus,
  idleTimeoutMs,
  isProtectedPath,
  parseActivity,
  shouldHeartbeat,
  warningMs,
} from "../lib/idle";

const MIN = 60_000;
const T0 = 1_800_000_000_000; // una hora cualquiera (ms)

describe("idleTimeoutMs", () => {
  it("por defecto son 5 minutos", () => {
    expect(idleTimeoutMs(undefined)).toBe(5 * MIN);
    expect(idleTimeoutMs("")).toBe(5 * MIN);
    expect(idleTimeoutMs("  ")).toBe(5 * MIN);
  });

  it("acepta minutos configurados", () => {
    expect(idleTimeoutMs("10")).toBe(10 * MIN);
    expect(idleTimeoutMs("1.5")).toBe(1.5 * MIN);
  });

  it("un valor que no es número se ignora y uno fuera de rango se ajusta", () => {
    expect(idleTimeoutMs("abc")).toBe(5 * MIN);
    expect(idleTimeoutMs("0")).toBe(1 * MIN);
    expect(idleTimeoutMs("-3")).toBe(1 * MIN);
    expect(idleTimeoutMs("999999")).toBe(24 * 60 * MIN);
  });
});

describe("idleStatus (se compara contra la hora, no contra un temporizador)", () => {
  const timeout = 5 * MIN;

  it("activo hasta los 4:30", () => {
    expect(idleStatus(T0, T0, timeout)).toEqual({ phase: "active", msLeft: timeout });
    expect(idleStatus(T0 + 4 * MIN + 29_999, T0, timeout).phase).toBe("active");
  });

  it("aviso desde los 4:30 con lo que falta", () => {
    expect(idleStatus(T0 + 4 * MIN + 30_000, T0, timeout)).toEqual({
      phase: "warning",
      msLeft: 30_000,
    });
    expect(idleStatus(T0 + 4 * MIN + 59_999, T0, timeout)).toMatchObject({
      phase: "warning",
      msLeft: 1,
    });
  });

  it("vence a los 5:00 exactos y no vuelve atrás", () => {
    expect(idleStatus(T0 + 5 * MIN, T0, timeout)).toEqual({ phase: "expired", msLeft: 0 });
    expect(idleStatus(T0 + 60 * MIN, T0, timeout).phase).toBe("expired");
  });

  it("una pestaña dormida que despierta tarde ya está vencida (no depende de un setTimeout)", () => {
    // Sin ningún tick entre medias: lo único que se mira es la hora.
    expect(idleStatus(T0 + 47 * MIN, T0, timeout).phase).toBe("expired");
  });

  it("una hora de actividad en el futuro (reloj adelantado) cuenta como ahora", () => {
    expect(idleStatus(T0, T0 + 10 * MIN, timeout)).toEqual({ phase: "active", msLeft: timeout });
  });

  it("con límites muy cortos el aviso ocupa como mucho la mitad", () => {
    expect(warningMs(5 * MIN)).toBe(30_000);
    expect(warningMs(40_000)).toBe(20_000);
    expect(idleStatus(T0 + 25_000, T0, 40_000).phase).toBe("warning");
    expect(idleStatus(T0 + 19_000, T0, 40_000).phase).toBe("active");
  });
});

describe("checkActivity (veredicto del proxy)", () => {
  const timeout = 5 * MIN;

  it("sin cookie o con basura: missing", () => {
    expect(checkActivity(undefined, T0, timeout)).toBe("missing");
    expect(checkActivity("", T0, timeout)).toBe("missing");
    expect(checkActivity("ayer", T0, timeout)).toBe("missing");
    expect(checkActivity("-5", T0, timeout)).toBe("missing");
    expect(checkActivity("1e12", T0, timeout)).toBe("missing");
  });

  it("dentro del límite: fresh, incluida la hora exacta anterior al vencimiento", () => {
    expect(checkActivity(String(T0), T0 + 5 * MIN - 1, timeout)).toBe("fresh");
    expect(checkActivity(String(T0), T0 + 4 * MIN, timeout)).toBe("fresh");
  });

  it("pasados 5 minutos: expired", () => {
    expect(checkActivity(String(T0), T0 + 5 * MIN, timeout)).toBe("expired");
    expect(checkActivity(String(T0 - 3 * 24 * 60 * MIN), T0, timeout)).toBe("expired");
  });

  it("una cookie con hora futura no expira", () => {
    expect(checkActivity(String(T0 + 9 * MIN), T0, timeout)).toBe("fresh");
  });
});

describe("parseActivity", () => {
  it("solo acepta una hora en milisegundos", () => {
    expect(parseActivity(String(T0))).toBe(T0);
    expect(parseActivity("123")).toBeNull();
    expect(parseActivity("12.5")).toBeNull();
    expect(parseActivity(null)).toBeNull();
  });
});

describe("shouldHeartbeat (cookie como mucho una vez por minuto)", () => {
  it("la primera vez siempre; luego, cada minuto", () => {
    expect(shouldHeartbeat(null, T0)).toBe(true);
    expect(shouldHeartbeat(T0, T0 + HEARTBEAT_MS - 1)).toBe(false);
    expect(shouldHeartbeat(T0, T0 + HEARTBEAT_MS)).toBe(true);
  });
});

describe("countdownText", () => {
  it.each([
    [30_000, "0:30"],
    [29_001, "0:30"],
    [27_000, "0:27"],
    [1, "0:01"],
    [0, "0:00"],
    [-50, "0:00"],
    [65_000, "1:05"],
  ])("%d ms -> %s", (ms, text) => {
    expect(countdownText(ms)).toBe(text);
  });
});

describe("isProtectedPath y la cookie", () => {
  it("coincide con las rutas que exigen sesión", () => {
    for (const p of [
      "/catalogo",
      "/catalogo/x",
      "/carrito",
      "/acceso",
      "/admin",
      "/admin/precios",
      "/cuenta/notificaciones",
    ]) {
      expect(isProtectedPath(p)).toBe(true);
    }
    for (const p of ["/", "/login", "/registro", "/offline", "/catalogos", "/administrador"]) {
      expect(isProtectedPath(p)).toBe(false);
    }
  });

  it("la cookie tiene un nombre estable", () => {
    expect(ACTIVITY_COOKIE).toBe("erpwb_activity");
  });
});
