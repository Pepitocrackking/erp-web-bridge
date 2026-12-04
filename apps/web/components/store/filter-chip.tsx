import Link from "next/link";
import { CloseIcon } from "../ui";

/** Filtro activo con su «quitar»: el enlace de quitar lleva a la misma pantalla sin ese filtro. */
export function FilterChip({
  label,
  removeHref,
  removeLabel,
}: {
  label: string;
  removeHref: string;
  /** Texto para lectores de pantalla, por ejemplo «Quitar la categoría Bebidas». */
  removeLabel: string;
}) {
  return (
    <span
      data-testid="filter-chip"
      className="inline-flex items-center gap-1 rounded-full bg-brand-100 py-1 pr-1 pl-3 text-sm font-medium text-brand-900"
    >
      {label}
      <Link
        href={removeHref}
        aria-label={removeLabel}
        className="inline-flex size-6 items-center justify-center rounded-full hover:bg-brand-50 focus-visible:outline-2 focus-visible:outline-brand-700"
      >
        <CloseIcon aria-hidden="true" className="size-3.5" />
      </Link>
    </span>
  );
}
