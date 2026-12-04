import Link from "next/link";
import type { ReactNode } from "react";
import { SearchIcon } from "../ui";

/** Sin resultados: dice qué pasó y ofrece la salida (quitar los filtros). */
export function EmptyState({
  children,
  clearHref,
  clearLabel = "Ver todos los productos",
}: {
  children: ReactNode;
  clearHref?: string;
  clearLabel?: string;
}) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
      <span className="inline-flex size-14 items-center justify-center rounded-full bg-slate-100 text-slate-500">
        <SearchIcon aria-hidden="true" className="size-7" />
      </span>
      <p className="max-w-sm text-ink-muted">{children}</p>
      {clearHref && (
        <Link
          href={clearHref}
          className="rounded-full bg-brand-700 px-5 py-2 text-sm font-medium text-white hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
        >
          {clearLabel}
        </Link>
      )}
    </div>
  );
}
