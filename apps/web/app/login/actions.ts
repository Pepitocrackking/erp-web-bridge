"use server";

import { redirect } from "next/navigation";
import { demoAdminCredentials } from "../../lib/demo";
import { cookies } from "next/headers";
import { clearActivityCookie, touchActivityCookie } from "../../lib/idle-cookie";
import { ORG_COOKIE } from "../../lib/org-selection";
import type { FormState } from "../../lib/form-state";
import {
  classifySignInError,
  networkFailure,
  validateLoginInput,
  type LoginErrorCode,
  type LoginFailure,
} from "../../lib/login-errors";
import { createClient } from "../../lib/supabase/server";

export interface LoginFields {
  email: string;
}

/** `fields` conserva el correo (la contraseña nunca vuelve al navegador). */
export interface LoginState extends FormState<LoginFields> {
  code?: LoginErrorCode;
  focus?: "email" | "password";
  invalid?: boolean;
}

function failed(failure: LoginFailure, email: string): LoginState {
  return {
    error: failure.message,
    code: failure.code,
    focus: failure.focus,
    invalid: failure.invalid,
    fields: { email },
  };
}

export async function signIn(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  const missing = validateLoginInput(email, password);
  if (missing) return failed(missing, email);

  let failure: LoginFailure | null = null;
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    // Usuario inexistente y contraseña mala dan el mismo mensaje: no se revelan cuentas.
    if (error) failure = classifySignInError(error);
  } catch {
    failure = networkFailure();
  }
  if (failure) return failed(failure, email);
  await touchActivityCookie();
  // Sin acceso aprobado todavía, /catalogo manda a /acceso, que explica el estado de la solicitud.
  redirect("/catalogo");
}

/**
 * "Entrar como Administrador Demo": solo con DEMO_MODE=true en el servidor (se comprueba aquí
 * aunque el botón esté oculto, porque una acción de servidor se puede invocar sin la pantalla).
 */
export async function signInDemo(): Promise<void> {
  const credentials = demoAdminCredentials();
  if (!credentials) redirect("/login");
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword(credentials);
  if (error) redirect("/login?demo=error");
  await touchActivityCookie();
  redirect("/admin");
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  await clearActivityCookie();
  (await cookies()).delete(ORG_COOKIE);
  redirect("/login");
}

/**
 * Cierre por inactividad (lo dispara `app/idle-guard.tsx`): termina la sesión de este navegador y
 * vuelve al login con el motivo. `scope: "local"` no toca las sesiones del usuario en otros equipos.
 */
export async function signOutForInactivity() {
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  await clearActivityCookie();
  (await cookies()).delete(ORG_COOKIE);
  redirect("/login?motivo=inactividad");
}
