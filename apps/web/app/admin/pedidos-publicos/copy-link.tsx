"use client";

import { Button, notify } from "../../../components/ui";

export function CopyLink({ url }: { url: string }) {
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(url);
          notify.success("Enlace copiado");
        } catch {
          notify.error("No se pudo copiar. Selecciónalo y cópialo a mano.");
        }
      }}
    >
      Copiar enlace
    </Button>
  );
}
