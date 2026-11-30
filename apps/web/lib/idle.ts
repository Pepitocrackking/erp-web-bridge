/**
 * Cierre de sesión por inactividad: lógica pura (sin DOM ni Next) que comparten el navegador
 * (`app/idle-guard.tsx`), el proxy (`proxy.ts`) y las pruebas.
 *
 * Cómo funciona:
 *  - El navegador anota la hora de la última actividad (ratón, teclado, toque, scroll) en
 *    `localStorage` —así la ven todas las pestañas— y, como mucho una vez por minuto, en la cookie
 *    `erpwb_activity`.
 *  - Se decide siempre comparando la hora actual con la de la última actividad, no contando con un
 *    `setTimeout`: un navegador que duerme una pestaña en segundo plano no alarga la sesión.
 *  - El proxy rechaza, ya en el servidor, una sesión cuya cookie de actividad es más vieja que el
 *    límite: cubre a quien cerró el navegador y vuelve más tarde.
 *
 * La cookie es solo una marca de hora (no es un secreto ni un permiso): quien la altera solo alarga
 * su propia sesión, que de todos modos vence con el token de Supabase.
 */

export const ACTIVITY_COOKIE = "erpwb_activity";
export const ACTIVITY_STORAGE_KEY = "erpwb:last-activity";

export const DEFAULT_IDLE_MINUTES = 5;
const MIN_IDLE_MINUTES = 1;
const MAX_IDLE_MINUTES = 24 * 60;

/** Aviso previo: cuánto antes del cierre aparece la cuenta regresiva. */
export const IDLE_WARNING_MS = 30_000;
/** La cookie de actividad se renueva como mucho una vez por este tiempo. */
export const HEARTBEAT_MS = 60_000;
/** Los eventos de actividad se anotan como mucho una vez por este tiempo. */
export const ACTIVITY_THROTTLE_MS = 1_000;
/** Cuánto dura la cookie en el navegador (más que cualquier límite de inactividad). */
export const ACTIVITY_COOKIE_MAX_AGE_S = 30 * 24 * 60 * 60;

/** Rutas que exigen sesión (las mismas para el proxy y para el temporizador del navegador). */
export const PROTECTED_PREFIXES = [
  "/catalogo",
  "/carrito",
  "/pedidos",
  "/acceso",
  "/admin",
  "/cuenta",
];

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * Límite de inactividad en milisegundos. `NEXT_PUBLIC_IDLE_TIMEOUT_MINUTES` (por defecto 5);
 * un valor que no sea un número se ignora y uno fuera de 1 a 1440 minutos se ajusta.
 */
export function idleTimeoutMs(
  raw: string | undefined = process.env.NEXT_PUBLIC_IDLE_TIMEOUT_MINUTES,
) {
  const parsed = raw === undefined || raw.trim() === "" ? NaN : Number(raw);
  const minutes = Number.isFinite(parsed) ? parsed : DEFAULT_IDLE_MINUTES;
  return Math.min(Math.max(minutes, MIN_IDLE_MINUTES), MAX_IDLE_MINUTES) * 60_000;
}

/** Con límites muy cortos el aviso no puede ocupar más de la mitad del tiempo. */
export function warningMs(timeoutMs: number): number {
  return Math.min(IDLE_WARNING_MS, Math.floor(timeoutMs / 2));
}

export type IdlePhase = "active" | "warning" | "expired";

export interface IdleStatus {
  phase: IdlePhase;
  /** Milisegundos que faltan para el cierre (0 si ya venció). */
  msLeft: number;
}

/** Una hora de actividad en el futuro (reloj adelantado) cuenta como actividad de ahora. */
export function idleStatus(now: number, lastActivity: number, timeoutMs: number): IdleStatus {
  const idleFor = Math.max(0, now - lastActivity);
  const msLeft = Math.max(0, timeoutMs - idleFor);
  if (msLeft === 0) return { phase: "expired", msLeft };
  if (msLeft <= warningMs(timeoutMs)) return { phase: "warning", msLeft };
  return { phase: "active", msLeft };
}

/** Hora (ms desde 1970) guardada en la cookie o en `localStorage`; `null` si no es válida. */
export function parseActivity(value: string | null | undefined): number | null {
  if (!value || !/^\d{10,16}$/.test(value)) return null;
  return Number(value);
}

export type ActivityVerdict = "missing" | "fresh" | "expired";

/** Veredicto del servidor sobre la cookie de actividad de una petición autenticada. */
export function checkActivity(
  cookieValue: string | null | undefined,
  now: number,
  timeoutMs: number,
): ActivityVerdict {
  const last = parseActivity(cookieValue);
  if (last === null) return "missing";
  return idleStatus(now, last, timeoutMs).phase === "expired" ? "expired" : "fresh";
}

/** ¿Toca renovar la cookie? Como mucho una vez por minuto (o la primera vez). */
export function shouldHeartbeat(lastBeat: number | null, now: number): boolean {
  return lastBeat === null || now - lastBeat >= HEARTBEAT_MS;
}

/** `0:27` para una cuenta regresiva (se redondea hacia arriba: nunca muestra 0:00 con tiempo). */
export function countdownText(msLeft: number): string {
  const seconds = Math.ceil(Math.max(0, msLeft) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Atributos de la cookie de actividad (la fija el servidor al entrar y el navegador al renovarla). */
export function activityCookieAttributes(secure: boolean): string {
  return `Path=/; Max-Age=${ACTIVITY_COOKIE_MAX_AGE_S}; SameSite=Lax${secure ? "; Secure" : ""}`;
}
