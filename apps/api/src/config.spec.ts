import { loadConfig } from "./config";

describe("loadConfig", () => {
  it("sin variables usa la base local de Supabase y límites por defecto", () => {
    const c = loadConfig({});
    expect(c.databaseUrl).toContain("127.0.0.1:54322");
    // La API no conecta como `postgres` ni por defecto: usa el rol de mínimos privilegios (Fase 20.6).
    expect(new URL(c.databaseUrl).username).toBe("erp_api");
    expect(c.rateLimit).toEqual({
      store: "memory",
      windowSeconds: 60,
      default: 120,
      sync: 60,
      strict: 20,
    });
    expect(c.trustProxy).toBe(false);
    expect(c.docsEnabled).toBe(true);
  });

  it("lee los límites de las variables de entorno", () => {
    const c = loadConfig({
      RATE_LIMIT_WINDOW_SECONDS: "10",
      RATE_LIMIT_DEFAULT: "5",
      RATE_LIMIT_SYNC: "3",
      RATE_LIMIT_STRICT: "2",
    });
    expect(c.rateLimit).toMatchObject({ windowSeconds: 10, default: 5, sync: 3, strict: 2 });
  });

  it.each(["0", "-5", "abc", "", "1.5", "NaN"])(
    "un límite inválido (%p) cae al valor por defecto, nunca a 0 ni a ilimitado",
    (bad) => {
      expect(
        loadConfig({ RATE_LIMIT_DEFAULT: bad, RATE_LIMIT_WINDOW_SECONDS: bad }).rateLimit,
      ).toMatchObject({
        windowSeconds: 60,
        default: 120,
      });
    },
  );

  it("INTERNAL_TICK_SECRET: solo se acepta de 32 caracteres o más; si no, los endpoints internos quedan apagados", () => {
    expect(loadConfig({}).internal.tickSecret).toBeNull();
    expect(loadConfig({ INTERNAL_TICK_SECRET: "" }).internal.tickSecret).toBeNull();
    expect(loadConfig({ INTERNAL_TICK_SECRET: "a".repeat(31) }).internal.tickSecret).toBeNull();
    expect(
      loadConfig({ INTERNAL_TICK_SECRET: "  " + "a".repeat(32) + " " }).internal.tickSecret,
    ).toBe("a".repeat(32));
  });

  it("pedidos públicos: límites por defecto y valores inválidos que caen al defecto", () => {
    expect(loadConfig({}).publicOrders).toEqual({
      windowSeconds: 3600,
      docLimit: 6,
      phoneLimit: 10,
      orgLimit: 300,
    });
    expect(
      loadConfig({
        PUBLIC_ORDER_WINDOW_MINUTES: "30",
        PUBLIC_ORDER_DOC_LIMIT: "2",
        PUBLIC_ORDER_PHONE_LIMIT: "3",
        PUBLIC_ORDER_ORG_LIMIT: "50",
      }).publicOrders,
    ).toEqual({ windowSeconds: 1800, docLimit: 2, phoneLimit: 3, orgLimit: 50 });
    for (const bad of ["0", "-1", "abc", "1.5", ""]) {
      expect(loadConfig({ PUBLIC_ORDER_DOC_LIMIT: bad }).publicOrders.docLimit).toBe(6);
    }
  });

  it("RATE_LIMIT_STORE: memoria por defecto; solo «postgres» activa el contador compartido", () => {
    expect(loadConfig({}).rateLimit.store).toBe("memory");
    expect(loadConfig({ RATE_LIMIT_STORE: "postgres" }).rateLimit.store).toBe("postgres");
    expect(loadConfig({ RATE_LIMIT_STORE: " Postgres " }).rateLimit.store).toBe("postgres");
    expect(loadConfig({ RATE_LIMIT_STORE: "redis" }).rateLimit.store).toBe("memory");
  });

  it("TRUST_PROXY: número de saltos, true o apagado", () => {
    expect(loadConfig({ TRUST_PROXY: "1" }).trustProxy).toBe(1);
    expect(loadConfig({ TRUST_PROXY: "true" }).trustProxy).toBe(true);
    expect(loadConfig({ TRUST_PROXY: "false" }).trustProxy).toBe(false);
    expect(loadConfig({ TRUST_PROXY: "cualquier cosa" }).trustProxy).toBe(false);
  });

  it("DOCS_ENABLED=false apaga la documentación", () => {
    expect(loadConfig({ DOCS_ENABLED: "false" }).docsEnabled).toBe(false);
    expect(loadConfig({ DOCS_ENABLED: "true" }).docsEnabled).toBe(true);
    expect(loadConfig({ DOCS_ENABLED: "no sé" }).docsEnabled).toBe(true);
  });
});

describe("loadConfig: aviso de agente sin conexión (NOTIFY_*)", () => {
  it("por defecto está apagado y usa la misma ventana que el panel (3 min)", () => {
    expect(loadConfig({}).notify).toEqual({
      webhookUrl: null,
      webhookSecret: null,
      offlineAfterSeconds: 180,
      checkIntervalSeconds: 60,
    });
  });

  it("lee la URL, el secreto y los tiempos", () => {
    const c = loadConfig({
      NOTIFY_WEBHOOK_URL: " https://hooks.ejemplo.com/erp ",
      NOTIFY_WEBHOOK_SECRET: "s3creto",
      NOTIFY_OFFLINE_AFTER_SECONDS: "600",
      NOTIFY_CHECK_INTERVAL_SECONDS: "30",
    });
    expect(c.notify).toEqual({
      webhookUrl: "https://hooks.ejemplo.com/erp",
      webhookSecret: "s3creto",
      offlineAfterSeconds: 600,
      checkIntervalSeconds: 30,
    });
  });

  it("una URL vacía lo deja apagado", () => {
    expect(loadConfig({ NOTIFY_WEBHOOK_URL: "  " }).notify.webhookUrl).toBeNull();
  });

  it("http solo se admite hacia localhost", () => {
    expect(loadConfig({ NOTIFY_WEBHOOK_URL: "http://localhost:9000/x" }).notify.webhookUrl).toBe(
      "http://localhost:9000/x",
    );
    expect(loadConfig({ NOTIFY_WEBHOOK_URL: "http://127.0.0.1:9000/x" }).notify.webhookUrl).toBe(
      "http://127.0.0.1:9000/x",
    );
    expect(() => loadConfig({ NOTIFY_WEBHOOK_URL: "http://hooks.ejemplo.com/x" })).toThrow(
      /NOTIFY_WEBHOOK_URL/,
    );
  });

  it.each(["no es una url", "ftp://x.com/y", "javascript:alert(1)", "https://"])(
    "una URL inválida (%p) detiene el arranque con un mensaje claro, no se ignora en silencio",
    (bad) => {
      expect(() => loadConfig({ NOTIFY_WEBHOOK_URL: bad })).toThrow(/NOTIFY_WEBHOOK_URL/);
    },
  );

  it.each(["0", "-1", "abc", "1.5"])("un tiempo inválido (%p) cae al valor por defecto", (bad) => {
    const c = loadConfig({
      NOTIFY_OFFLINE_AFTER_SECONDS: bad,
      NOTIFY_CHECK_INTERVAL_SECONDS: bad,
    });
    expect(c.notify.offlineAfterSeconds).toBe(180);
    expect(c.notify.checkIntervalSeconds).toBe(60);
  });
});

describe("loadConfig: fuentes de la tasa BCV", () => {
  it("por defecto usa bcv.org.ve y la API pública de respaldo", () => {
    const { bcv } = loadConfig({});
    expect(bcv).toEqual({
      primaryUrl: "https://www.bcv.org.ve/",
      fallbackUrl: "https://ve.dolarapi.com/v1/dolares/oficial",
      timeoutMs: 10_000,
      maxJumpPercent: 25,
      checkIntervalSeconds: 60,
      schedulerEnabled: true,
    });
  });
  it("BCV_FALLBACK_URL vacía apaga el respaldo", () => {
    expect(loadConfig({ BCV_FALLBACK_URL: "" }).bcv.fallbackUrl).toBeNull();
  });
  it("acepta http solo hacia localhost y rechaza el resto", () => {
    expect(loadConfig({ BCV_URL: "http://127.0.0.1:9999/" }).bcv.primaryUrl).toBe(
      "http://127.0.0.1:9999/",
    );
    expect(() => loadConfig({ BCV_URL: "http://bcv.org.ve/" })).toThrow(/https/);
    expect(() => loadConfig({ BCV_URL: "no es url" })).toThrow(/URL válida/);
  });
});

describe("loadConfig: WhatsApp", () => {
  it("por defecto no hay credenciales y apunta a la Graph API", () => {
    expect(loadConfig({}).whatsapp).toEqual({
      baseUrl: "https://graph.facebook.com/v21.0",
      phoneNumberId: null,
      accessToken: null,
      timeoutMs: 10_000,
      checkIntervalSeconds: 10,
      maxAttempts: 5,
      expireHours: 24,
      offlineAfterSeconds: 180,
      schedulerEnabled: true,
      botInline: true,
      appSecret: null,
      verifyToken: null,
      botPhoneLimit: 30,
      botPhoneWindowMinutes: 10,
      botOutboundPerHour: 120,
      reopenTemplate: "erp_bridge_reanudar_chat",
      reopenLanguage: "es",
    });
  });
  it("WHATSAPP_APP_SECRET y WHATSAPP_VERIFY_TOKEN: el webhook solo se enciende con ambos bien formados", () => {
    expect(loadConfig({ WHATSAPP_APP_SECRET: " s3cr3t " }).whatsapp.appSecret).toBe("s3cr3t");
    expect(loadConfig({ WHATSAPP_APP_SECRET: "  " }).whatsapp.appSecret).toBeNull();
    // El token de verificación es adivinable si es corto: se rechaza (queda apagado).
    expect(loadConfig({ WHATSAPP_VERIFY_TOKEN: "a".repeat(15) }).whatsapp.verifyToken).toBeNull();
    expect(loadConfig({ WHATSAPP_VERIFY_TOKEN: " " + "a".repeat(16) }).whatsapp.verifyToken).toBe(
      "a".repeat(16),
    );
  });
  it("PUBLIC_WEB_URL: sin barra final, https (o localhost) y una URL mal escrita detiene el arranque", () => {
    expect(loadConfig({}).publicWebUrl).toBeNull();
    expect(loadConfig({ PUBLIC_WEB_URL: "https://tienda.example.com/" }).publicWebUrl).toBe(
      "https://tienda.example.com",
    );
    expect(loadConfig({ PUBLIC_WEB_URL: "http://localhost:3100" }).publicWebUrl).toBe(
      "http://localhost:3100",
    );
    expect(() => loadConfig({ PUBLIC_WEB_URL: "http://tienda.example.com" })).toThrow(/https/);
  });
  it("las credenciales salen solo del entorno y se recortan", () => {
    const w = loadConfig({
      WHATSAPP_PHONE_NUMBER_ID: " 123 ",
      WHATSAPP_ACCESS_TOKEN: " tok ",
      WHATSAPP_SCHEDULER: "false",
    }).whatsapp;
    expect(w).toMatchObject({ phoneNumberId: "123", accessToken: "tok", schedulerEnabled: false });
  });
  it("http solo hacia localhost (el simulador) y una URL mal escrita detiene el arranque", () => {
    expect(loadConfig({ WHATSAPP_API_BASE: "http://localhost:3997/v21.0" }).whatsapp.baseUrl).toBe(
      "http://localhost:3997/v21.0",
    );
    expect(() => loadConfig({ WHATSAPP_API_BASE: "http://graph.facebook.com/v21.0" })).toThrow(
      /https/,
    );
    expect(() => loadConfig({ WHATSAPP_API_BASE: "nada" })).toThrow(/URL válida/);
  });
});
