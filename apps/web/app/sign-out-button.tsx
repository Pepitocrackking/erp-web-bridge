"use client";

import { Button, LogoutIcon } from "../components/ui";
import { signOut } from "./login/actions";
import { clearPrivateCache } from "./pwa";

/** Cerrar sesión: antes de salir se olvidan las páginas guardadas para uso sin conexión (son de este usuario). */
export function SignOutButton({ className }: { className?: string }) {
  return (
    <form action={signOut} onSubmit={() => clearPrivateCache()}>
      <Button
        type="submit"
        variant="ghost"
        size="sm"
        icon={<LogoutIcon className="size-4" />}
        className={className}
      >
        Salir
      </Button>
    </form>
  );
}
