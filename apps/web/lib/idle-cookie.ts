import { cookies } from "next/headers";
import { ACTIVITY_COOKIE, ACTIVITY_COOKIE_MAX_AGE_S } from "./idle";

/**
 * Cookie de actividad desde acciones de servidor. Se fija al iniciar sesión (para que la hora
 * vieja de una sesión anterior no cierre la nueva) y se borra al salir. No es `httpOnly`: el
 * navegador la renueva mientras haya actividad (ver `app/idle-guard.tsx`).
 */
export async function touchActivityCookie(): Promise<void> {
  (await cookies()).set(ACTIVITY_COOKIE, String(Date.now()), {
    path: "/",
    maxAge: ACTIVITY_COOKIE_MAX_AGE_S,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
  });
}

export async function clearActivityCookie(): Promise<void> {
  (await cookies()).delete(ACTIVITY_COOKIE);
}
