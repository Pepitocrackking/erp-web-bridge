"use client";

import type { ReactNode } from "react";
import { ConfirmProvider } from "./confirm-dialog";
import { Toaster } from "./toast";

/** Monta una sola vez los avisos emergentes y el diálogo de confirmación. Va en el layout raíz. */
export function UiProvider({ children }: { children: ReactNode }) {
  return (
    <ConfirmProvider>
      {children}
      <Toaster />
    </ConfirmProvider>
  );
}
