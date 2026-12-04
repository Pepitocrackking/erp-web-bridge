import Link from "next/link";
import type { ReactNode } from "react";
import { StoreIcon } from "../ui";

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
  nameAs = "h1",
}: {
  name: string;
  /** A dónde lleva el nombre de la tienda. */
  home: string;
  menu?: ReactNode;
  /** Sin buscador (carrito, pedidos): la fila queda con el nombre y las acciones. */
  search?: ReactNode;
  actions: ReactNode;
  /** `p` cuando la pantalla tiene su propio título principal (por ejemplo «Tu carrito»). */
  nameAs?: "h1" | "p";
}) {
  const Name = nameAs;
  return (
    <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 shadow-(--shadow-header) backdrop-blur supports-[backdrop-filter]:bg-white/85">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 sm:px-8">
        <div className="order-1 flex min-w-0 items-center gap-1 sm:gap-2">
          {menu}
          <Name className="min-w-0 text-lg leading-tight font-bold sm:text-xl">
            <Link href={home} className="flex items-center gap-2 text-brand-900 hover:underline">
              <span
                aria-hidden="true"
                className="hidden size-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-brand-600 to-brand-800 text-white sm:inline-flex"
              >
                <StoreIcon className="size-4" />
              </span>
              <span className="block max-w-[7rem] truncate sm:max-w-[14rem]">{name}</span>
            </Link>
          </Name>
        </div>
        {search && (
          <div className="order-3 w-full sm:order-2 sm:w-auto sm:min-w-0 sm:flex-1">
            <div className="sm:mx-auto sm:max-w-xl">{search}</div>
          </div>
        )}
        <div
          className={`order-2 ml-auto flex shrink-0 items-center gap-2 sm:order-3 ${search ? "sm:ml-0" : ""}`}
        >
          {actions}
        </div>
      </div>
    </header>
  );
}
