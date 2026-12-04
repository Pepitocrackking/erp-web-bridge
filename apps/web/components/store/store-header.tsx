import Link from "next/link";
import type { ReactNode } from "react";

/**
 * Cabecera fija de la tienda. Escritorio: hamburguesa + nombre a la izquierda, buscador ancho al centro, carrito y
 * cuenta a la derecha. Teléfono: una primera fila con hamburguesa, nombre y acciones, y el buscador a todo el ancho
 * debajo. Es una pieza de presentación: recibe cada parte ya armada (`menu`, `search`, `actions`).
 */
export function StoreHeader({
  name,
  home,
  menu,
  search,
  actions,
}: {
  name: string;
  /** A dónde lleva el nombre de la tienda. */
  home: string;
  menu?: ReactNode;
  search: ReactNode;
  actions: ReactNode;
}) {
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 shadow-(--shadow-header) backdrop-blur supports-[backdrop-filter]:bg-white/85">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 sm:px-8">
        <div className="order-1 flex min-w-0 items-center gap-1 sm:gap-2">
          {menu}
          <h1 className="min-w-0 text-lg leading-tight font-bold sm:text-xl">
            <Link
              href={home}
              className="block max-w-[11rem] truncate text-brand-900 hover:underline sm:max-w-[16rem]"
            >
              {name}
            </Link>
          </h1>
        </div>
        <div className="order-3 w-full sm:order-2 sm:w-auto sm:min-w-0 sm:flex-1">
          <div className="sm:mx-auto sm:max-w-xl">{search}</div>
        </div>
        <div className="order-2 ml-auto flex shrink-0 items-center gap-2 sm:order-3 sm:ml-0">
          {actions}
        </div>
      </div>
    </header>
  );
}
