import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  ACTIVITY_COOKIE,
  ACTIVITY_COOKIE_MAX_AGE_S,
  checkActivity,
  idleTimeoutMs,
  isProtectedPath,
} from "./lib/idle";
import { supabaseEnv } from "./lib/supabase/env";

/**
 * Refresca la sesión de Supabase en cada petición (los Server Components no pueden escribir
 * cookies) y manda al login a quien no tenga sesión en una ruta protegida.
 */
export async function proxy(request: NextRequest) {
  const { url, anonKey } = supabaseEnv();
  let response = NextResponse.next({ request });

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
        // Una respuesta que fija cookies de sesión no debe cachearse (ni en un CDN).
        for (const [key, value] of Object.entries(headers)) response.headers.set(key, value);
      },
    },
  });

  // getUser() valida el token contra Auth; getSession() solo lee la cookie y no es de fiar aquí.
  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { pathname } = request.nextUrl;
  const isProtected = isProtectedPath(pathname);

  if (user && isProtected) {
    // Inactividad: la cookie de actividad la renueva el navegador mientras el usuario hace algo
    // (app/idle-guard.tsx). Si está más vieja que el límite —alguien dejó la sesión abierta y el
    // navegador cerrado—, se termina la sesión aquí, antes de servir nada.
    const verdict = checkActivity(
      request.cookies.get(ACTIVITY_COOKIE)?.value,
      Date.now(),
      idleTimeoutMs(),
    );
    if (verdict === "expired") {
      await supabase.auth.signOut({ scope: "local" });
      const login = request.nextUrl.clone();
      login.pathname = "/login";
      login.search = "?motivo=inactividad";
      const redirect = NextResponse.redirect(login);
      for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
      redirect.cookies.delete(ACTIVITY_COOKIE);
      return redirect;
    }
    // Sesiones anteriores a esta función (o sin cookie): empiezan a contar desde ahora.
    if (verdict === "missing") {
      response.cookies.set(ACTIVITY_COOKIE, String(Date.now()), {
        path: "/",
        maxAge: ACTIVITY_COOKIE_MAX_AGE_S,
        sameSite: "lax",
        secure: request.nextUrl.protocol === "https:",
      });
    }
  }

  if (!user && isProtected) {
    const login = request.nextUrl.clone();
    login.pathname = "/login";
    login.search = "";
    const redirect = NextResponse.redirect(login);
    // Conserva las cookies que el refresco haya podido fijar.
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return redirect;
  }
  return response;
}

export const config = {
  // Excluye estáticos de Next y archivos con extensión (iconos, manifest, service worker).
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.[a-zA-Z0-9]+$).*)"],
};
