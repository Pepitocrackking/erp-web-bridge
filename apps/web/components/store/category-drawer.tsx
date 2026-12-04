"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { CategoriesIcon, CloseIcon, MenuIcon, cn } from "../ui";

export interface DrawerLink {
  label: string;
  href: string;
  /** Cantidad de productos de la categoría (se muestra al lado). */
  count?: number;
  active?: boolean;
}

/**
 * Hamburguesa de la esquina superior izquierda: abre un panel lateral con las categorías (y los filtros rápidos).
 * Es un `<dialog>` modal nativo: el resto de la página queda inerte, el foco no se escapa, Esc y el clic en el fondo
 * cierran, y al cerrar el foco vuelve a la hamburguesa. Al elegir una categoría el panel se cierra.
 */
export function CategoryDrawer({
  storeName,
  all,
  categories,
  filters = [],
}: {
  storeName: string;
  /** «Todas las categorías»: quita el filtro de categoría. */
  all: DrawerLink;
  categories: DrawerLink[];
  /** Filtros rápidos que no son categorías (por ejemplo «Solo disponibles»). */
  filters?: DrawerLink[];
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const titleId = useId();
  // Cualquier navegación (también «atrás» del navegador) deja el panel cerrado.
  const searchParams = useSearchParams().toString();
  useEffect(() => {
    dialogRef.current?.close();
  }, [searchParams]);

  function show() {
    dialogRef.current?.showModal();
    setOpen(true);
  }
  function hide() {
    dialogRef.current?.close();
  }

  const row = (link: DrawerLink) => (
    <li key={link.href}>
      <Link
        href={link.href}
        onClick={hide}
        aria-current={link.active ? "page" : undefined}
        className={cn(
          "flex items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-base transition-colors focus-visible:outline-2 focus-visible:outline-brand-700",
          link.active ? "bg-brand-100 font-semibold text-brand-900" : "text-ink hover:bg-slate-100",
        )}
      >
        <span className="min-w-0 truncate">{link.label}</span>
        {link.count !== undefined && (
          <span
            className={cn(
              "shrink-0 rounded-full px-2 py-0.5 text-xs",
              link.active ? "bg-white text-brand-900" : "bg-slate-100 text-slate-700",
            )}
          >
            {link.count}
          </span>
        )}
      </Link>
    </li>
  );

  return (
    <>
      <button
        type="button"
        onClick={show}
        aria-label="Categorías"
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid="categories-button"
        className="inline-flex h-11 shrink-0 items-center gap-2 rounded-full px-3 text-ink hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
      >
        <MenuIcon aria-hidden="true" className="size-6" />
        <span aria-hidden="true" className="hidden text-sm font-medium sm:inline">
          Categorías
        </span>
      </button>

      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        data-testid="categories-drawer"
        onClose={() => setOpen(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) hide(); // clic en el fondo
        }}
        className="store-drawer m-0 h-dvh max-h-dvh w-80 max-w-[85vw] overflow-hidden bg-white p-0 text-ink shadow-2xl backdrop:bg-slate-900/50"
      >
        <div className="flex h-full flex-col">
          <div className="flex items-center justify-between gap-2 border-b border-slate-200 px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              <CategoriesIcon aria-hidden="true" className="size-5 shrink-0 text-brand-700" />
              <h2 id={titleId} className="truncate text-lg font-bold">
                Categorías
              </h2>
            </div>
            <button
              type="button"
              onClick={hide}
              aria-label="Cerrar las categorías"
              className="inline-flex size-9 items-center justify-center rounded-full hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-brand-700"
            >
              <CloseIcon aria-hidden="true" className="size-5" />
            </button>
          </div>
          <p className="px-4 pt-3 text-sm text-ink-muted">{storeName}</p>
          <nav aria-label="Categorías de productos" className="flex-1 overflow-y-auto px-2 py-2">
            <ul className="flex flex-col gap-0.5">
              {row(all)}
              {categories.map(row)}
            </ul>
            {filters.length > 0 && (
              <>
                <p className="mt-4 px-3 pb-1 text-xs font-semibold tracking-wide text-ink-muted uppercase">
                  Filtros
                </p>
                <ul className="flex flex-col gap-0.5">{filters.map(row)}</ul>
              </>
            )}
          </nav>
        </div>
      </dialog>
    </>
  );
}
