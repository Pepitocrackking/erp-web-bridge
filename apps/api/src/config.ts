import { CHAT_REOPEN_TEMPLATE } from "@erp-web-bridge/shared-types";

export interface RateLimitConfig {
  /**
   * RATE_LIMIT_STORE: dónde se cuentan las peticiones. `memory` (por defecto): en el proceso, suficiente con una sola
   * instancia (Docker, local). `postgres`: en la base, compartido entre instancias (obligatorio en Vercel).
   */
  store: "memory" | "postgres";
  /** Ventana de conteo en segundos. */
  windowSeconds: number;
  /** Peticiones por ventana, por IP y por ruta, en el resto de endpoints. */
  default: number;
  /** Ingesta masiva del agente (/v1/sync/*). */
  sync: number;
  /** Escrituras de usuarios con efecto en dinero: crear pedidos y fijar la tasa. */
  strict: number;
}

/** Aviso externo (webhook) cuando el agente local de una organización deja de dar señales. */
export interface NotifyConfig {
  /** NOTIFY_WEBHOOK_URL. Vacío = apagado (el panel avisa igual). https, o http hacia localhost. */
  webhookUrl: string | null;
  /** NOTIFY_WEBHOOK_SECRET. Si existe, el cuerpo se firma con HMAC-SHA256 en `x-erp-bridge-signature`. */
  webhookSecret: string | null;
  /** NOTIFY_OFFLINE_AFTER_SECONDS: sin latido durante este tiempo = sin conexión (igual que el panel). */
  offlineAfterSeconds: number;
  /** NOTIFY_CHECK_INTERVAL_SECONDS: cada cuánto revisa la API las organizaciones. */
  checkIntervalSeconds: number;
}

/** Fuentes de la tasa oficial (BCV) y límites de la lectura automática. */
export interface BcvConfig {
  /** BCV_URL: portada de bcv.org.ve (fuente primaria). */
  primaryUrl: string;
  /** BCV_FALLBACK_URL: API pública de respaldo (formato DolarAPI). Vacío = sin respaldo. */
  fallbackUrl: string | null;
  /** BCV_TIMEOUT_MS: espera máxima por fuente. */
  timeoutMs: number;
  /** BCV_MAX_JUMP_PERCENT: variación máxima aceptada frente a la tasa anterior. */
  maxJumpPercent: number;
  /** BCV_CHECK_INTERVAL_SECONDS: cada cuánto revisa la API qué organizaciones deben actualizar. */
  checkIntervalSeconds: number;
  /** BCV_SCHEDULER=false apaga la revisión periódica (las pruebas); el botón «Actualizar ahora» sigue funcionando. */
  schedulerEnabled: boolean;
}

/**
 * Notificaciones por WhatsApp (Cloud API de Meta). Las credenciales son de quien opera la plataforma y van SOLO por
 * entorno: nunca en el repositorio ni en la base de datos.
 */
export interface WhatsAppConfig {
  /** WHATSAPP_API_BASE: raíz de la Graph API. https, o http hacia localhost (el simulador de pruebas). */
  baseUrl: string;
  /** WHATSAPP_PHONE_NUMBER_ID: identificador del número emisor en Meta. */
  phoneNumberId: string | null;
  /** WHATSAPP_ACCESS_TOKEN: token del sistema (permiso whatsapp_business_messaging). Es un secreto. */
  accessToken: string | null;
  /** WHATSAPP_TIMEOUT_MS: espera máxima por envío. */
  timeoutMs: number;
  /** WHATSAPP_CHECK_INTERVAL_SECONDS: cada cuánto revisa la API eventos nuevos y envíos pendientes. */
  checkIntervalSeconds: number;
  /** WHATSAPP_MAX_ATTEMPTS: intentos por mensaje antes de darlo por fallido. */
  maxAttempts: number;
  /** WHATSAPP_EXPIRE_HOURS: un aviso que no se pudo enviar en este tiempo caduca (un «pedido recibido» de ayer ya no sirve). */
  expireHours: number;
  /** WHATSAPP_OFFLINE_AFTER_SECONDS: sin latido durante este tiempo = agente sin conexión (igual que el panel). */
  offlineAfterSeconds: number;
  /** WHATSAPP_SCHEDULER=false apaga la revisión periódica (las pruebas la invocan a mano). */
  schedulerEnabled: boolean;
  /**
   * WHATSAPP_BOT_INLINE=false: el webhook no intenta contestar al instante tras guardar el mensaje; solo lo hace el
   * tick. Las pruebas lo apagan para controlar cuándo se procesa.
   */
  botInline: boolean;
  /**
   * WHATSAPP_APP_SECRET: secreto de la app de Meta con el que se firma cada webhook (`X-Hub-Signature-256`). Es un
   * secreto: solo por entorno. Sin él, el webhook entrante no existe (404).
   */
  appSecret: string | null;
  /**
   * WHATSAPP_VERIFY_TOKEN: palabra que se escribe en el panel de Meta al registrar el webhook (`hub.verify_token`).
   * Menos de 16 caracteres o vacío = verificación apagada (404).
   */
  verifyToken: string | null;
  /** WHATSAPP_BOT_PHONE_LIMIT: mensajes que se atienden por teléfono dentro de la ventana; los de más se descartan. */
  botPhoneLimit: number;
  /** WHATSAPP_BOT_PHONE_WINDOW_MINUTES: ventana de ese límite. */
  botPhoneWindowMinutes: number;
  /** WHATSAPP_BOT_OUTBOUND_PER_HOUR: tope de mensajes que el bot envía a un mismo teléfono por hora (frena bucles y costo). */
  botOutboundPerHour: number;
  /** WHATSAPP_REOPEN_TEMPLATE / WHATSAPP_REOPEN_LANGUAGE: plantilla con la que el personal reabre una conversación fuera de las 24 h. */
  reopenTemplate: string;
  reopenLanguage: string;
}

/** Conexión a PostgreSQL: tamaño del pool y CA propia para el TLS del pooler de Supabase. */
export interface DatabasePoolConfig {
  /** DATABASE_POOL_MAX: conexiones por instancia. En funciones sin servidor, 1 a 3 (cada instancia tiene su pool). */
  max: number;
  /** DATABASE_CA_FILE: certificado raíz (PEM) con el que se verifica el servidor. Vacío = CA del sistema. */
  caFile: string | null;
}

/** Endpoints internos que dispara el planificador (`pg_cron` + `pg_net`) en lugar de temporizadores. */
export interface InternalConfig {
  /** INTERNAL_TICK_SECRET: cabecera `x-internal-secret`. Menos de 32 caracteres o vacío = endpoints apagados (404). */
  tickSecret: string | null;
}

/**
 * Límites de los pedidos públicos (Fase 22.2), además del límite por IP de todas las rutas. Se cuentan en la base
 * (compartidos entre instancias) con claves HASHEADAS: la cédula y el teléfono no se guardan en claro.
 */
export interface PublicOrdersConfig {
  /** PUBLIC_ORDER_WINDOW_MINUTES: ventana de conteo. */
  windowSeconds: number;
  /** PUBLIC_ORDER_DOC_LIMIT: pedidos por cédula o RIF y tienda dentro de la ventana (frena el spam a nombre de otro). */
  docLimit: number;
  /** PUBLIC_ORDER_PHONE_LIMIT: pedidos por teléfono y tienda dentro de la ventana. */
  phoneLimit: number;
  /** PUBLIC_ORDER_ORG_LIMIT: pedidos públicos por tienda y ventana: tope de lo que puede llegar al ERP por esta vía. */
  orgLimit: number;
}

export interface AppConfig {
  /**
   * WEB_FORWARD_SECRET (mínimo 32 caracteres): secreto que comparten la web (servidor de Next) y la API. Con él, la web
   * puede decir de qué IP viene el visitante de una ruta pública (`x-client-ip`) y el límite por IP cuenta por visitante
   * y no por el servidor de la web. Sin él (o más corto), la cabecera se ignora.
   */
  webForwardSecret: string | null;
  internal: InternalConfig;
  databaseUrl: string;
  database: DatabasePoolConfig;
  /** Secreto HS256 con el que Supabase Auth firma los JWT (SUPABASE_JWT_SECRET). */
  jwtSecret: string;
  /**
   * JWKS de Supabase Auth (SUPABASE_JWKS_URL): claves públicas con las que se verifican los JWT ES256,
   * que es como firma el CLI reciente y los proyectos nuevos.
   */
  jwksUrl: string;
  /** Emisor exigido en el claim `iss` (SUPABASE_JWT_ISSUER). Vacío = no se comprueba. */
  jwtIssuer: string | null;
  rateLimit: RateLimitConfig;
  publicOrders: PublicOrdersConfig;
  /**
   * Cuántos proxies de confianza hay delante de la API (TRUST_PROXY). Apagado por defecto: así
   * un cliente no puede saltarse el rate limit inventando la cabecera X-Forwarded-For.
   */
  trustProxy: boolean | number;
  /** Publica /docs y /openapi.json (DOCS_ENABLED, por defecto sí). */
  docsEnabled: boolean;
  notify: NotifyConfig;
  bcv: BcvConfig;
  whatsapp: WhatsAppConfig;
  /**
   * PUBLIC_WEB_URL: dirección pública de la web (sin «/» final). El bot la usa para dar el enlace de registro a quien
   * escribe sin estar registrado. Vacía = el bot no da enlace. https, o http hacia localhost.
   */
  publicWebUrl: string | null;
}

/** Entero positivo de una variable de entorno; cualquier otra cosa cae al valor por defecto. */
function positiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || !/^[0-9]+$/.test(raw.trim())) return fallback;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

/** Un secreto corto se rechaza (queda apagado) en vez de aceptarse: es adivinable. */
export const MIN_TICK_SECRET_LENGTH = 32;
function parseTickSecret(raw: string | undefined): string | null {
  const value = raw?.trim();
  return value && value.length >= MIN_TICK_SECRET_LENGTH ? value : null;
}

/** Igual que el secreto del planificador: uno corto es adivinable, así que se rechaza en vez de aceptarse. */
export const MIN_VERIFY_TOKEN_LENGTH = 16;
function parseVerifyToken(raw: string | undefined): string | null {
  const value = raw?.trim();
  return value && value.length >= MIN_VERIFY_TOKEN_LENGTH ? value : null;
}

function parseTrustProxy(raw: string | undefined): boolean | number {
  if (raw === undefined) return false;
  const value = raw.trim().toLowerCase();
  if (value === "true") return true;
  if (/^[0-9]+$/.test(value)) return Number(value) || false;
  return false;
}

/**
 * URL del webhook. Una URL mal escrita detiene el arranque: ignorarla en silencio dejaría al
 * operador creyendo que está protegido por un aviso que nunca se envía.
 */
function parseWebhookUrl(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`NOTIFY_WEBHOOK_URL no es una URL válida: ${JSON.stringify(value)}`);
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol === "https:" || (url.protocol === "http:" && loopback)) return value;
  throw new Error("NOTIFY_WEBHOOK_URL debe ser https (http solo se admite hacia localhost)");
}

/** URL de una fuente de tasa: https, o http hacia localhost (pruebas). Una mal escrita detiene el arranque. */
function parseSourceUrl(
  name: string,
  raw: string | undefined,
  fallback: string | null,
): string | null {
  const value = raw === undefined ? fallback : raw.trim() || null;
  if (value === null) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} no es una URL válida: ${JSON.stringify(value)}`);
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol === "https:" || (url.protocol === "http:" && loopback)) return value;
  throw new Error(`${name} debe ser https (http solo se admite hacia localhost)`);
}

/** Valores por defecto: la base y el secreto de la pila local de `supabase start`. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    // Por defecto, el rol de mínimos privilegios de la API (migración ..0900); la contraseña local la pone el seed.
    databaseUrl:
      env.DATABASE_URL ?? "postgresql://erp_api:erp_api_local_dev@127.0.0.1:54322/postgres",
    internal: { tickSecret: parseTickSecret(env.INTERNAL_TICK_SECRET) },
    database: {
      max: positiveInt(env.DATABASE_POOL_MAX, 10),
      caFile: env.DATABASE_CA_FILE?.trim() || null,
    },
    jwtSecret: env.SUPABASE_JWT_SECRET ?? "super-secret-jwt-token-with-at-least-32-characters-long",
    jwksUrl: env.SUPABASE_JWKS_URL ?? "http://127.0.0.1:54321/auth/v1/.well-known/jwks.json",
    jwtIssuer: env.SUPABASE_JWT_ISSUER?.trim() || null,
    rateLimit: {
      store: env.RATE_LIMIT_STORE?.trim().toLowerCase() === "postgres" ? "postgres" : "memory",
      windowSeconds: positiveInt(env.RATE_LIMIT_WINDOW_SECONDS, 60),
      default: positiveInt(env.RATE_LIMIT_DEFAULT, 120),
      sync: positiveInt(env.RATE_LIMIT_SYNC, 60),
      strict: positiveInt(env.RATE_LIMIT_STRICT, 20),
    },
    webForwardSecret: parseTickSecret(env.WEB_FORWARD_SECRET),
    publicOrders: {
      windowSeconds: positiveInt(env.PUBLIC_ORDER_WINDOW_MINUTES, 60) * 60,
      docLimit: positiveInt(env.PUBLIC_ORDER_DOC_LIMIT, 6),
      phoneLimit: positiveInt(env.PUBLIC_ORDER_PHONE_LIMIT, 10),
      orgLimit: positiveInt(env.PUBLIC_ORDER_ORG_LIMIT, 300),
    },
    trustProxy: parseTrustProxy(env.TRUST_PROXY),
    docsEnabled: env.DOCS_ENABLED?.trim().toLowerCase() !== "false",
    notify: {
      webhookUrl: parseWebhookUrl(env.NOTIFY_WEBHOOK_URL),
      webhookSecret: env.NOTIFY_WEBHOOK_SECRET?.trim() || null,
      offlineAfterSeconds: positiveInt(env.NOTIFY_OFFLINE_AFTER_SECONDS, 180),
      checkIntervalSeconds: positiveInt(env.NOTIFY_CHECK_INTERVAL_SECONDS, 60),
    },
    bcv: {
      primaryUrl: parseSourceUrl("BCV_URL", env.BCV_URL, "https://www.bcv.org.ve/") as string,
      fallbackUrl: parseSourceUrl(
        "BCV_FALLBACK_URL",
        env.BCV_FALLBACK_URL,
        "https://ve.dolarapi.com/v1/dolares/oficial",
      ),
      timeoutMs: positiveInt(env.BCV_TIMEOUT_MS, 10_000),
      maxJumpPercent: positiveInt(env.BCV_MAX_JUMP_PERCENT, 25),
      checkIntervalSeconds: positiveInt(env.BCV_CHECK_INTERVAL_SECONDS, 60),
      schedulerEnabled: env.BCV_SCHEDULER?.trim().toLowerCase() !== "false",
    },
    publicWebUrl:
      parseSourceUrl("PUBLIC_WEB_URL", env.PUBLIC_WEB_URL, null)?.replace(/\/+$/, "") ?? null,
    whatsapp: {
      baseUrl: parseSourceUrl(
        "WHATSAPP_API_BASE",
        env.WHATSAPP_API_BASE,
        "https://graph.facebook.com/v21.0",
      ) as string,
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID?.trim() || null,
      accessToken: env.WHATSAPP_ACCESS_TOKEN?.trim() || null,
      timeoutMs: positiveInt(env.WHATSAPP_TIMEOUT_MS, 10_000),
      checkIntervalSeconds: positiveInt(env.WHATSAPP_CHECK_INTERVAL_SECONDS, 10),
      maxAttempts: positiveInt(env.WHATSAPP_MAX_ATTEMPTS, 5),
      expireHours: positiveInt(env.WHATSAPP_EXPIRE_HOURS, 24),
      offlineAfterSeconds: positiveInt(env.WHATSAPP_OFFLINE_AFTER_SECONDS, 180),
      schedulerEnabled: env.WHATSAPP_SCHEDULER?.trim().toLowerCase() !== "false",
      botInline: env.WHATSAPP_BOT_INLINE?.trim().toLowerCase() !== "false",
      appSecret: env.WHATSAPP_APP_SECRET?.trim() || null,
      verifyToken: parseVerifyToken(env.WHATSAPP_VERIFY_TOKEN),
      botPhoneLimit: positiveInt(env.WHATSAPP_BOT_PHONE_LIMIT, 30),
      botPhoneWindowMinutes: positiveInt(env.WHATSAPP_BOT_PHONE_WINDOW_MINUTES, 10),
      botOutboundPerHour: positiveInt(env.WHATSAPP_BOT_OUTBOUND_PER_HOUR, 120),
      reopenTemplate: env.WHATSAPP_REOPEN_TEMPLATE?.trim() || CHAT_REOPEN_TEMPLATE.defaultName,
      reopenLanguage: env.WHATSAPP_REOPEN_LANGUAGE?.trim() || CHAT_REOPEN_TEMPLATE.defaultLanguage,
    },
  };
}

export const APP_CONFIG = Symbol("APP_CONFIG");
