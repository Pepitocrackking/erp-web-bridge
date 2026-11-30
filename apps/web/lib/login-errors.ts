/**
 * Mensajes del inicio de sesión. Regla de seguridad: un correo que no existe y una contraseña mala
 * dan **el mismo** mensaje (`invalid_credentials`); nunca se dice cuál de los dos falló, para no
 * revelar qué cuentas existen. «Correo sin confirmar» es seguro mostrarlo: Supabase solo lo
 * devuelve cuando la contraseña ya fue correcta.
 */

export type LoginErrorCode =
  | "missing_fields"
  | "invalid_credentials"
  | "email_not_confirmed"
  | "rate_limited"
  | "network"
  | "banned"
  | "unknown";

export interface LoginFailure {
  code: LoginErrorCode;
  message: string;
  /** Campo que debe recibir el foco para corregir. */
  focus: "email" | "password";
  /** Marca los campos como inválidos (borde rojo y `aria-invalid`). */
  invalid: boolean;
}

/** Lo mínimo que se lee de un error de `@supabase/auth-js`. */
export interface AuthErrorLike {
  name?: string;
  status?: number;
  code?: string;
  message?: string;
}

const MESSAGES: Record<LoginErrorCode, string> = {
  missing_fields: "Ingresa tu correo y tu contraseña.",
  invalid_credentials: "Correo o contraseña incorrectos.",
  email_not_confirmed: "Tu correo aún no está confirmado. Revisa tu bandeja de entrada.",
  rate_limited: "Demasiados intentos. Espera unos minutos e inténtalo de nuevo.",
  network: "No se pudo conectar. Revisa tu conexión e inténtalo de nuevo.",
  banned: "Esta cuenta está desactivada. Contacta a tu proveedor.",
  unknown: "No se pudo iniciar sesión. Inténtalo de nuevo.",
};

function failure(code: LoginErrorCode, focus: LoginFailure["focus"] = "password"): LoginFailure {
  return { code, message: MESSAGES[code], focus, invalid: code === "invalid_credentials" };
}

/** Falta el correo o la contraseña: se avisa antes de llamar a Supabase. */
export function validateLoginInput(email: string, password: string): LoginFailure | null {
  if (!email) return failure("missing_fields", "email");
  if (!password) return failure("missing_fields", "password");
  return null;
}

export function classifySignInError(error: AuthErrorLike): LoginFailure {
  const text = error.message ?? "";
  const status = error.status;

  if (status === 429 || error.code === "over_request_rate_limit" || /rate limit/i.test(text)) {
    return failure("rate_limited");
  }
  if (error.code === "email_not_confirmed" || /email not confirmed/i.test(text)) {
    return failure("email_not_confirmed");
  }
  if (error.code === "user_banned" || /banned/i.test(text)) {
    return failure("banned");
  }
  if (
    error.code === "invalid_credentials" ||
    error.code === "user_not_found" ||
    /invalid login credentials/i.test(text)
  ) {
    return failure("invalid_credentials");
  }
  if (
    error.name === "AuthRetryableFetchError" ||
    status === 0 ||
    (status !== undefined && status >= 500) ||
    /fetch failed|network/i.test(text)
  ) {
    return failure("network");
  }
  return failure("unknown");
}

/** Un fallo que no vino de Supabase sino de la red o del servidor (excepción lanzada). */
export function networkFailure(): LoginFailure {
  return failure("network");
}
