"use client";

import { toast, Toaster as SonnerToaster } from "sonner";

/**
 * Avisos emergentes que desaparecen solos (agregado al carrito, pedido recibido…). Para mensajes
 * que deben quedarse en la pantalla (errores de un formulario) usa `Alert`.
 */
export const notify = {
  success: (message: string) => toast.success(message),
  error: (message: string) => toast.error(message, { duration: 8000 }),
  warning: (message: string) => toast.warning(message, { duration: 6000 }),
  info: (message: string) => toast.info(message),
};

/** Contenedor de avisos: se monta una sola vez en el layout (ver `UiProvider`). */
export function Toaster() {
  return (
    <SonnerToaster
      position="bottom-center"
      richColors
      closeButton
      duration={4000}
      containerAriaLabel="Notificaciones"
    />
  );
}
