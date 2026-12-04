"use client";

import Link from "next/link";
import { CartIcon, cn } from "../ui";
import { useCart } from "../../lib/use-cart";

/** Texto del contador: más de 99 se abrevia para que la burbuja no crezca. */
export function countLabel(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/**
 * Carrito de la cabecera: un icono de color con el número de productos distintos. No lleva la palabra a la vista
 * (se sobreentiende); el nombre accesible sí la dice y añade el contador, para lectores de pantalla.
 */
export function CartButton({
  scope,
  href,
  label = "Carrito",
  testId,
}: {
  /** Ámbito del carrito (`cartScope(...)` o `publicCartScope(...)`). */
  scope: string;
  href: string;
  /** Nombre accesible: «Carrito», o «Mi pedido» en la tienda pública. */
  label?: string;
  testId?: string;
}) {
  const { items } = useCart(scope);
  const count = items.length;
  const name =
    count === 0
      ? `${label}, vacío`
      : `${label}, ${count} ${count === 1 ? "producto" : "productos"}`;
  return (
    <Link
      href={href}
      aria-label={name}
      data-testid={testId}
      className="relative inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-brand-700 text-white shadow-sm transition-colors hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
    >
      <CartIcon aria-hidden="true" className="size-5" />
      {/* El texto lo dice el nombre accesible: la burbuja es solo visual. */}
      <span
        aria-hidden="true"
        data-testid="cart-count"
        className={cn(
          "absolute -top-1 -right-1 min-w-5 rounded-full bg-accent-700 px-1 text-center text-xs leading-5 font-bold text-white ring-2 ring-white",
          count === 0 && "hidden",
        )}
      >
        {countLabel(count)}
      </span>
    </Link>
  );
}
