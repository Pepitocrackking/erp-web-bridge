import { act, fireEvent, render, screen } from "@testing-library/react";

// La acción real redirige y no devuelve nada útil: una promesa que no termina evita avisos de act().
const signOutForInactivity = jest.fn(() => new Promise<void>(() => {}));
const hardNavigate = jest.fn();
let mockPath = "/catalogo";

jest.mock("next/navigation", () => ({ usePathname: () => mockPath }));
jest.mock("../app/login/actions", () => ({
  signOutForInactivity: (...args: unknown[]) => (signOutForInactivity as jest.Mock)(...args),
}));
jest.mock("../lib/navigate", () => ({ hardNavigate: (url: string) => hardNavigate(url) }));
const clearPrivateCache = jest.fn();
jest.mock("../app/pwa", () => ({ clearPrivateCache: () => clearPrivateCache() }));

import { IdleGuard } from "../app/idle-guard";
import { ACTIVITY_COOKIE, ACTIVITY_STORAGE_KEY } from "../lib/idle";

const SECOND = 1000;
const MIN = 60 * SECOND;
const T0 = 1_800_000_000_000;

// jsdom no implementa <dialog>.showModal() ni form.requestSubmit() con acciones: se simulan.
beforeAll(() => {
  const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
});

function advance(ms: number) {
  act(() => {
    jest.advanceTimersByTime(ms);
  });
}

const dialog = () => screen.getByTestId("idle-warning");
const isWarning = () => dialog().hasAttribute("open");
const cookieTs = () => Number(new RegExp(`${ACTIVITY_COOKIE}=(\\d+)`).exec(document.cookie)?.[1]);

beforeEach(() => {
  jest.useFakeTimers({ now: T0 });
  signOutForInactivity.mockClear();
  hardNavigate.mockClear();
  clearPrivateCache.mockClear();
  window.localStorage.clear();
  document.cookie = `${ACTIVITY_COOKIE}=; Max-Age=0; Path=/`;
  mockPath = "/catalogo";
});

afterEach(() => {
  jest.useRealTimers();
});

describe("IdleGuard", () => {
  it("sin actividad: aviso a los 4:30 con cuenta regresiva y cierre a los 5:00", () => {
    render(<IdleGuard />);
    expect(isWarning()).toBe(false);

    advance(4 * MIN + 29 * SECOND);
    expect(isWarning()).toBe(false);

    advance(1 * SECOND); // 4:30
    expect(isWarning()).toBe(true);
    expect(screen.getByTestId("idle-countdown")).toHaveTextContent("0:30");
    advance(3 * SECOND);
    expect(screen.getByTestId("idle-countdown")).toHaveTextContent("0:27");
    expect(signOutForInactivity).not.toHaveBeenCalled();

    advance(27 * SECOND); // 5:00
    expect(signOutForInactivity).toHaveBeenCalledTimes(1);
    expect(clearPrivateCache).toHaveBeenCalledTimes(1);
  });

  it("el aviso es un diálogo accesible con «Seguir conectado» enfocable", () => {
    render(<IdleGuard />);
    advance(4 * MIN + 30 * SECOND);
    expect(dialog()).toHaveAttribute("role", "alertdialog");
    expect(dialog()).toHaveAccessibleName("¿Sigues ahí?");
    expect(screen.getByRole("button", { name: "Seguir conectado" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Salir ahora" })).toBeInTheDocument();
  });

  it("la actividad antes del aviso reinicia la cuenta", () => {
    render(<IdleGuard />);
    advance(4 * MIN);
    fireEvent.mouseMove(window);
    advance(4 * MIN); // 8 min desde el inicio, 4 desde el último movimiento
    expect(isWarning()).toBe(false);
    expect(signOutForInactivity).not.toHaveBeenCalled();
    advance(30 * SECOND);
    expect(isWarning()).toBe(true);
  });

  it("cada tipo de entrada del usuario cuenta como actividad", () => {
    render(<IdleGuard />);
    for (const fire of [
      () => fireEvent.keyDown(window, { key: "a" }),
      () => fireEvent.touchStart(window),
      () => fireEvent.scroll(window),
      () => fireEvent.mouseDown(window),
      () => fireEvent.wheel(window),
    ]) {
      advance(4 * MIN);
      fire();
    }
    advance(4 * MIN);
    expect(signOutForInactivity).not.toHaveBeenCalled();
    expect(isWarning()).toBe(false);
  });

  it("«Seguir conectado» cierra el aviso y reinicia la cuenta", () => {
    render(<IdleGuard />);
    advance(4 * MIN + 40 * SECOND);
    expect(isWarning()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Seguir conectado" }));
    expect(isWarning()).toBe(false);
    advance(4 * MIN);
    expect(isWarning()).toBe(false);
    expect(signOutForInactivity).not.toHaveBeenCalled();
    advance(MIN); // 5 min desde que dijo «seguir»
    expect(signOutForInactivity).toHaveBeenCalledTimes(1);
  });

  it("Esc en el aviso equivale a seguir conectado", () => {
    render(<IdleGuard />);
    advance(4 * MIN + 45 * SECOND);
    fireEvent(dialog(), new Event("cancel", { cancelable: true }));
    expect(isWarning()).toBe(false);
    advance(2 * MIN);
    expect(signOutForInactivity).not.toHaveBeenCalled();
  });

  it("con el aviso abierto, mover el ratón NO reinicia la cuenta (hay que decidir)", () => {
    render(<IdleGuard />);
    advance(4 * MIN + 30 * SECOND);
    fireEvent.mouseMove(window);
    fireEvent.scroll(window);
    advance(30 * SECOND);
    expect(signOutForInactivity).toHaveBeenCalledTimes(1);
  });

  it("«Salir ahora» cierra la sesión sin esperar", () => {
    render(<IdleGuard />);
    advance(4 * MIN + 31 * SECOND);
    fireEvent.click(screen.getByRole("button", { name: "Salir ahora" }));
    expect(signOutForInactivity).toHaveBeenCalledTimes(1);
  });

  it("la actividad de OTRA pestaña (localStorage) evita el aviso y el cierre", () => {
    render(<IdleGuard />);
    advance(4 * MIN + 20 * SECOND);
    // Otra pestaña anota actividad ahora mismo.
    window.localStorage.setItem(ACTIVITY_STORAGE_KEY, String(Date.now()));
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: ACTIVITY_STORAGE_KEY }));
    });
    advance(40 * SECOND); // sin la otra pestaña ya habría vencido
    expect(isWarning()).toBe(false);
    expect(signOutForInactivity).not.toHaveBeenCalled();
  });

  it("el aviso se retira solo si otra pestaña muestra actividad", () => {
    render(<IdleGuard />);
    advance(4 * MIN + 35 * SECOND);
    expect(isWarning()).toBe(true);
    window.localStorage.setItem(ACTIVITY_STORAGE_KEY, String(Date.now()));
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: ACTIVITY_STORAGE_KEY }));
    });
    expect(isWarning()).toBe(false);
  });

  it("una pestaña dormida (sin temporizadores) cierra al despertar, porque compara horas", () => {
    render(<IdleGuard />);
    // El navegador congeló los temporizadores 47 minutos: la hora saltó, ningún tick corrió.
    act(() => {
      jest.setSystemTime(T0 + 47 * MIN);
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(signOutForInactivity).toHaveBeenCalledTimes(1);
  });

  it("no cierra dos veces aunque pasen más segundos", () => {
    render(<IdleGuard />);
    advance(5 * MIN);
    advance(10 * SECOND);
    expect(signOutForInactivity).toHaveBeenCalledTimes(1);
  });

  it("la cookie de actividad se renueva como mucho una vez por minuto", () => {
    render(<IdleGuard />);
    const first = cookieTs();
    expect(first).toBe(T0);

    advance(20 * SECOND);
    fireEvent.mouseMove(window);
    advance(20 * SECOND);
    fireEvent.mouseMove(window);
    expect(cookieTs()).toBe(first); // aún no pasó un minuto

    advance(25 * SECOND); // 65 s
    fireEvent.mouseMove(window);
    expect(cookieTs()).toBe(T0 + 65 * SECOND);
    // localStorage sí se actualiza con cada actividad (lo leen las otras pestañas).
    expect(Number(window.localStorage.getItem(ACTIVITY_STORAGE_KEY))).toBe(T0 + 65 * SECOND);
  });

  it("fuera de las pantallas con sesión no corre ni avisa", () => {
    mockPath = "/login";
    const { container } = render(<IdleGuard />);
    advance(10 * MIN);
    expect(container).toBeEmptyDOMElement();
    expect(signOutForInactivity).not.toHaveBeenCalled();
    expect(document.cookie).not.toContain(ACTIVITY_COOKIE);
  });

  it("si el servidor no responde, igual lleva al login con el motivo", () => {
    render(<IdleGuard />);
    advance(5 * MIN);
    expect(hardNavigate).not.toHaveBeenCalled();
    advance(4 * SECOND);
    expect(hardNavigate).toHaveBeenCalledWith("/login?motivo=inactividad");
  });
});
