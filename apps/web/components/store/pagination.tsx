import Link from "next/link";
import { cn } from "../ui";

/** Páginas anterior y siguiente: el texto de los enlaces («← Anterior», «Siguiente →») es parte del contrato de las pruebas. */
export function Pagination({
  label,
  page,
  pageCount,
  prevHref,
  nextHref,
}: {
  label: string;
  page: number;
  pageCount: number;
  prevHref: string;
  nextHref: string;
}) {
  if (pageCount <= 1) return null;
  const link =
    "inline-flex h-10 items-center rounded-full border px-4 text-sm font-medium transition-colors";
  return (
    <nav aria-label={label} className="mt-8 flex items-center justify-center gap-3 sm:gap-4">
      {page > 1 ? (
        <Link
          href={prevHref}
          rel="prev"
          className={cn(link, "border-slate-300 bg-white text-ink hover:bg-slate-100")}
        >
          ← Anterior
        </Link>
      ) : (
        <span aria-hidden="true" className={cn(link, "border-transparent text-slate-500")}>
          ← Anterior
        </span>
      )}
      <span className="text-sm text-ink-muted">
        Página {page} de {pageCount}
      </span>
      {page < pageCount ? (
        <Link
          href={nextHref}
          rel="next"
          className={cn(link, "border-slate-300 bg-white text-ink hover:bg-slate-100")}
        >
          Siguiente →
        </Link>
      ) : (
        <span aria-hidden="true" className={cn(link, "border-transparent text-slate-500")}>
          Siguiente →
        </span>
      )}
    </nav>
  );
}
