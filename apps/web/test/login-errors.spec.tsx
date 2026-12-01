import {
  classifySignInError,
  networkFailure,
  validateLoginInput,
  type AuthErrorLike,
} from "../lib/login-errors";

describe("validateLoginInput", () => {
  it("pide el correo primero y luego la contraseña, con el foco en el campo que falta", () => {
    expect(validateLoginInput("", "x")).toMatchObject({ code: "missing_fields", focus: "email" });
    expect(validateLoginInput("a@b.c", "")).toMatchObject({
      code: "missing_fields",
      focus: "password",
    });
    expect(validateLoginInput("a@b.c", "x")).toBeNull();
  });
});

describe("classifySignInError", () => {
  const WRONG = "Correo o contraseña incorrectos.";

  it("usuario inexistente y contraseña mala dan EXACTAMENTE el mismo resultado", () => {
    // Supabase devuelve el mismo error en ambos casos; aunque devolviera user_not_found, igual.
    const badPassword = classifySignInError({
      name: "AuthApiError",
      status: 400,
      code: "invalid_credentials",
      message: "Invalid login credentials",
    });
    const unknownUser = classifySignInError({
      name: "AuthApiError",
      status: 400,
      code: "user_not_found",
      message: "User not found",
    });
    const legacy = classifySignInError({ status: 400, message: "Invalid login credentials" });
    expect(unknownUser).toEqual(badPassword);
    expect(legacy).toEqual(badPassword);
    expect(badPassword).toEqual({
      code: "invalid_credentials",
      message: WRONG,
      focus: "password",
      invalid: true,
    });
  });

  it("el mensaje de credenciales no dice cuál de los dos datos falló", () => {
    expect(WRONG).not.toMatch(/no existe|no registrado|usuario|contraseña es incorrecta/i);
  });

  it.each<[string, AuthErrorLike, string, string]>([
    [
      "demasiados intentos (429)",
      { status: 429, code: "over_request_rate_limit", message: "Too many requests" },
      "rate_limited",
      "Demasiados intentos. Espera unos minutos e inténtalo de nuevo.",
    ],
    [
      "límite sin código",
      { message: "email rate limit exceeded" },
      "rate_limited",
      "Demasiados intentos. Espera unos minutos e inténtalo de nuevo.",
    ],
    [
      "correo sin confirmar",
      { status: 400, code: "email_not_confirmed", message: "Email not confirmed" },
      "email_not_confirmed",
      "Tu correo aún no está confirmado. Revisa tu bandeja de entrada.",
    ],
    [
      "cuenta bloqueada",
      { status: 400, code: "user_banned", message: "User is banned" },
      "banned",
      "Esta cuenta está desactivada. Contacta a tu proveedor.",
    ],
    [
      "sin red",
      { name: "AuthRetryableFetchError", status: 0, message: "fetch failed" },
      "network",
      "No se pudo conectar. Revisa tu conexión e inténtalo de nuevo.",
    ],
    [
      "servidor caído (503)",
      { status: 503, message: "Service unavailable" },
      "network",
      "No se pudo conectar. Revisa tu conexión e inténtalo de nuevo.",
    ],
    [
      "error desconocido",
      { status: 418, message: "algo raro" },
      "unknown",
      "No se pudo iniciar sesión. Inténtalo de nuevo.",
    ],
  ])("%s", (_name, error, code, message) => {
    const result = classifySignInError(error);
    expect(result.code).toBe(code);
    expect(result.message).toBe(message);
    expect(result.invalid).toBe(false);
  });

  it("un error inesperado no filtra detalles internos al usuario", () => {
    const result = classifySignInError({ status: 418, message: 'relation "auth.users" failed' });
    expect(result.message).not.toMatch(/relation|auth\.users/);
  });

  it("un fallo lanzado como excepción se trata como de red", () => {
    expect(networkFailure().code).toBe("network");
  });
});
