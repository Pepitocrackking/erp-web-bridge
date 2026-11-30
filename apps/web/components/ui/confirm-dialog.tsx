"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "./button";
import { AlertIcon } from "./icons";

export interface ConfirmOptions {
  title: string;
  message?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** `danger` para acciones destructivas: pinta el botón de rojo y pone el foco en «Cancelar». */
  tone?: "default" | "danger";
}

type Confirm = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<Confirm | null>(null);

/**
 * Pide confirmación con un diálogo de la app (nunca `window.confirm`). Devuelve una promesa:
 * `true` si acepta; `false` si cancela, pulsa Esc o hace clic fuera.
 *
 * ```tsx
 * const ask = useConfirm();
 * if (await ask({ title: "¿Vaciar el carrito?", tone: "danger" })) cart.clear();
 * ```
 */
export function useConfirm(): Confirm {
  const confirm = useContext(ConfirmContext);
  if (!confirm) throw new Error("useConfirm necesita estar dentro de <UiProvider>");
  return confirm;
}

interface Pending {
  options: ConfirmOptions;
  resolve: (accepted: boolean) => void;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const messageId = useId();

  const confirm = useCallback<Confirm>(
    (options) =>
      new Promise<boolean>((resolve) => {
        // Una confirmación nueva cancela la que siguiera abierta.
        pendingRef.current?.resolve(false);
        const next = { options, resolve };
        pendingRef.current = next;
        setPending(next);
      }),
    [],
  );

  // `showModal()` da lo que un diálogo accesible necesita: el resto de la página queda inerte, el
  // foco no se escapa, Esc cierra y al cerrar el foco vuelve a donde estaba.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (pending && dialog && !dialog.open) {
      dialog.showModal();
      // El botón preferido (`data-autofocus`) recibe el foco; `autoFocus` de React no basta aquí.
      dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
  }, [pending]);

  function settle(accepted: boolean) {
    const current = pendingRef.current;
    pendingRef.current = null;
    current?.resolve(accepted);
    dialogRef.current?.close();
    setPending(null);
  }

  const options = pending?.options;
  const danger = options?.tone === "danger";

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {options && (
        <dialog
          ref={dialogRef}
          role={danger ? "alertdialog" : "dialog"}
          aria-labelledby={titleId}
          aria-describedby={options.message ? messageId : undefined}
          onCancel={(event) => {
            event.preventDefault(); // Esc: lo cerramos nosotros para resolver la promesa.
            settle(false);
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) settle(false); // clic en el fondo
          }}
          className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-lg border border-line bg-white p-0 text-ink shadow-xl backdrop:bg-black/40"
        >
          <div className="flex flex-col gap-4 p-6">
            <div className="flex items-start gap-3">
              {danger && (
                <AlertIcon aria-hidden="true" className="mt-1 size-5 shrink-0 text-danger-700" />
              )}
              <div className="flex flex-col gap-1">
                <h2 id={titleId} className="text-lg font-semibold">
                  {options.title}
                </h2>
                {options.message && (
                  <div id={messageId} aria-live="assertive" className="text-sm text-ink-muted">
                    {options.message}
                  </div>
                )}
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                variant="secondary"
                data-autofocus={danger || undefined}
                onClick={() => settle(false)}
              >
                {options.cancelLabel ?? "Cancelar"}
              </Button>
              <Button
                variant={danger ? "danger" : "primary"}
                data-autofocus={!danger || undefined}
                onClick={() => settle(true)}
              >
                {options.confirmLabel ?? "Aceptar"}
              </Button>
            </div>
          </div>
        </dialog>
      )}
    </ConfirmContext.Provider>
  );
}
