"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, CheckIcon, LogoutIcon } from "../components/ui";
import {
  ACTIVITY_COOKIE,
  ACTIVITY_STORAGE_KEY,
  ACTIVITY_THROTTLE_MS,
  activityCookieAttributes,
  countdownText,
  idleStatus,
  idleTimeoutMs,
  isProtectedPath,
  parseActivity,
  shouldHeartbeat,
  type IdleStatus,
} from "../lib/idle";
import { hardNavigate } from "../lib/navigate";
import { signOutForInactivity } from "./login/actions";
import { clearPrivateCache } from "./pwa";

/** Lo que cuenta como «el usuario está haciendo algo». */
const ACTIVITY_EVENTS = [
  "mousemove",
  "mousedown",
  "pointerdown",
  "keydown",
  "touchstart",
  "wheel",
  "scroll",
] as const;

/** Si el cierre de sesión por el servidor no responde (sin red), se va al login igualmente. */
const LOGOUT_FALLBACK_MS = 4_000;

function readSharedActivity(): number | null {
  try {
    return parseActivity(window.localStorage.getItem(ACTIVITY_STORAGE_KEY));
  } catch {
    return null; // localStorage bloqueado: solo cuenta la actividad de esta pestaña
  }
}

/**
 * Cierra la sesión tras 5 minutos sin actividad (`NEXT_PUBLIC_IDLE_TIMEOUT_MINUTES`).
 *
 *  - Solo corre en las pantallas con sesión.
 *  - La actividad de **cualquier pestaña** cuenta: se comparte por `localStorage`.
 *  - Decide comparando la hora de ahora con la de la última actividad, así que una pestaña en
 *    segundo plano —cuyos temporizadores el navegador frena— se cierra igual al despertar.
 *  - A los 4:30 aparece un aviso con cuenta regresiva y «Seguir conectado».
 *  - Renueva la cookie de actividad (que valida `proxy.ts`) como mucho una vez por minuto.
 */
export function IdleGuard() {
  const pathname = usePathname();
  const enabled = isProtectedPath(pathname);
  const timeoutMs = idleTimeoutMs();

  const [status, setStatus] = useState<IdleStatus>({ phase: "active", msLeft: timeoutMs });
  const lastActivity = useRef(0);
  const lastBeat = useRef<number | null>(null);
  const phaseRef = useRef<IdleStatus["phase"]>("active");
  const loggingOut = useRef(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const logoutForm = useRef<HTMLFormElement>(null);

  /** Anota actividad: pestañas (localStorage) y servidor (cookie, como mucho por minuto). */
  const record = useCallback((now: number) => {
    lastActivity.current = now;
    try {
      window.localStorage.setItem(ACTIVITY_STORAGE_KEY, String(now));
    } catch {
      // sin localStorage: la cookie sigue funcionando
    }
    if (shouldHeartbeat(lastBeat.current, now)) {
      lastBeat.current = now;
      const secure = window.location.protocol === "https:";
      document.cookie = `${ACTIVITY_COOKIE}=${now}; ${activityCookieAttributes(secure)}`;
    }
  }, []);

  const logout = useCallback(() => {
    if (loggingOut.current) return;
    loggingOut.current = true;
    clearPrivateCache();
    // La acción de servidor cierra la sesión y redirige a /login?motivo=inactividad.
    logoutForm.current?.requestSubmit();
    window.setTimeout(() => {
      hardNavigate("/login?motivo=inactividad");
    }, LOGOUT_FALLBACK_MS);
  }, []);

  const tick = useCallback(() => {
    const now = Date.now();
    // La actividad de otra pestaña puede ser más reciente que la de esta.
    const shared = readSharedActivity();
    if (shared !== null && shared > lastActivity.current) lastActivity.current = shared;
    const next = idleStatus(now, lastActivity.current, timeoutMs);
    phaseRef.current = next.phase;
    // Durante el aviso se actualiza cada segundo (la cuenta regresiva); fuera de él, solo al cambiar de fase.
    setStatus((prev) => (prev.phase === next.phase && next.phase !== "warning" ? prev : next));
    if (next.phase === "expired") logout();
  }, [logout, timeoutMs]);

  useEffect(() => {
    if (!enabled) return;
    loggingOut.current = false;
    // Cargar o recorrer una pantalla con sesión es actividad.
    lastBeat.current = null;
    record(Date.now());
    tick();

    let lastSeen = 0;
    const onActivity = () => {
      // Con el aviso abierto solo cuenta pulsar «Seguir conectado» (o actividad en otra pestaña).
      if (phaseRef.current !== "active") return;
      const now = Date.now();
      if (now - lastSeen < ACTIVITY_THROTTLE_MS) return;
      lastSeen = now;
      record(now);
    };
    for (const name of ACTIVITY_EVENTS) {
      window.addEventListener(name, onActivity, { passive: true, capture: true });
    }
    const interval = window.setInterval(tick, 1000);
    // Al volver a la pestaña o recibir actividad de otra, se decide al instante.
    const onWake = () => tick();
    const onStorage = (event: StorageEvent) => {
      if (event.key === ACTIVITY_STORAGE_KEY) tick();
    };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    window.addEventListener("pageshow", onWake);
    window.addEventListener("storage", onStorage);
    return () => {
      for (const name of ACTIVITY_EVENTS) {
        window.removeEventListener(name, onActivity, { capture: true });
      }
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("focus", onWake);
      window.removeEventListener("pageshow", onWake);
      window.removeEventListener("storage", onStorage);
    };
  }, [enabled, record, tick]);

  // El aviso es un <dialog> modal: el foco queda dentro y el resto de la página, inerte.
  const warning = enabled && status.phase === "warning";
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (warning && !dialog.open) {
      dialog.showModal();
      // `autoFocus` de React solo actúa al montar y este diálogo ya está montado.
      dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    if (!warning && dialog.open) dialog.close();
  }, [warning]);

  function stayConnected() {
    record(Date.now());
    tick();
  }

  if (!enabled) return null;
  return (
    <>
      <dialog
        ref={dialogRef}
        role="alertdialog"
        aria-labelledby="idle-title"
        aria-describedby="idle-message"
        data-testid="idle-warning"
        onCancel={(event) => {
          event.preventDefault(); // Esc = sigo aquí
          stayConnected();
        }}
        className="m-auto w-[min(26rem,calc(100vw-2rem))] rounded-lg border border-line bg-white p-0 text-ink shadow-xl backdrop:bg-black/40"
      >
        <div className="flex flex-col gap-4 p-6">
          <h2 id="idle-title" className="text-lg font-semibold">
            ¿Sigues ahí?
          </h2>
          <p id="idle-message" className="text-sm text-ink-muted">
            Por seguridad, tu sesión se cerrará por inactividad en{" "}
            <strong
              className="tabular-nums text-ink"
              data-testid="idle-countdown"
              aria-hidden="true"
            >
              {countdownText(status.msLeft)}
            </strong>
            <span className="sr-only">menos de 30 segundos</span>.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" icon={<LogoutIcon className="size-4" />} onClick={logout}>
              Salir ahora
            </Button>
            <Button data-autofocus icon={<CheckIcon className="size-4" />} onClick={stayConnected}>
              Seguir conectado
            </Button>
          </div>
        </div>
      </dialog>
      <form ref={logoutForm} action={signOutForInactivity} hidden aria-hidden="true" />
    </>
  );
}
