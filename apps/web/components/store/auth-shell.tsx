import type { ReactNode } from "react";
import { StoreIcon } from "../ui";

/** Marco de las pantallas de entrada (entrar, crear cuenta): marca arriba, formulario en una tarjeta, enlaces debajo. */
export function AuthShell({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-6 px-4 py-10">
      <div className="flex flex-col items-center gap-3 text-center">
        <span
          aria-hidden="true"
          className="inline-flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-600 to-brand-800 text-white shadow-(--shadow-card)"
        >
          <StoreIcon className="size-7" />
        </span>
        <div>
          <h1 className="text-2xl font-bold">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-ink-muted">{subtitle}</p>}
        </div>
      </div>
      <div className="rounded-2xl bg-white p-6 shadow-(--shadow-card) ring-1 ring-slate-200">
        {children}
      </div>
      {footer}
    </main>
  );
}
