import Link from "next/link";
import { ChevronRightIcon } from "../ui";
import { productCountLabel, storeInitial, storeTone } from "../../lib/store-theme";

/**
 * Tarjeta de una tienda en la portada. Todo el cuadro es el enlace a `/pedir/<slug>`. Los trazos verdes (la franja de
 * arriba, el borde y el círculo de la flecha) se ven SIEMPRE; al pasar el ratón (o enfocarla con teclado) la tarjeta se
 * eleva, la franja engorda, el borde y la flecha se vuelven más intensos, el icono crece y gira un poco y la flecha se
 * adelanta. Con «reducir movimiento» no se desplaza nada: solo cambian los colores.
 */
export function StoreCard({
  slug,
  name,
  productCount,
  index = 0,
}: {
  slug: string;
  name: string;
  productCount: number;
  /** Posición en la lista: escalona la aparición. */
  index?: number;
}) {
  return (
    <Link
      href={`/pedir/${slug}`}
      data-testid="store-card"
      style={{ animationDelay: `${Math.min(index, 8) * 60}ms` }}
      className="store-rise group relative flex h-full flex-col gap-4 overflow-hidden rounded-2xl bg-white p-5 shadow-(--shadow-card) ring-1 ring-brand-600/30 transition duration-300 ease-out hover:-translate-y-1.5 hover:shadow-(--shadow-card-hover) hover:ring-brand-600 focus-visible:-translate-y-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700 motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:focus-visible:translate-y-0"
    >
      <span
        aria-hidden="true"
        data-testid="store-card-accent"
        className="absolute inset-x-0 top-0 h-1.5 bg-gradient-to-r from-brand-600 via-teal-600 to-brand-800 transition-all duration-500 ease-out group-hover:h-2 group-hover:brightness-110 group-focus-visible:h-2"
      />
      <span
        aria-hidden="true"
        className={`inline-flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br ${storeTone(slug)} text-2xl font-bold text-white shadow-sm transition-transform duration-300 ease-out group-hover:scale-110 group-hover:-rotate-6 group-focus-visible:scale-110 motion-reduce:transform-none`}
      >
        {storeInitial(name)}
      </span>
      <span className="flex flex-col gap-0.5">
        <span className="line-clamp-2 text-lg leading-snug font-semibold text-ink">{name}</span>
        <span className="text-sm text-ink-muted">{productCountLabel(productCount)}</span>
      </span>
      <span className="mt-auto inline-flex items-center justify-between gap-2 text-sm font-semibold text-brand-800">
        Hacer un pedido
        <span
          aria-hidden="true"
          data-testid="store-card-arrow"
          className="inline-flex size-7 items-center justify-center rounded-full bg-brand-50 text-brand-800 ring-1 ring-brand-100 transition-all duration-300 ease-out group-hover:translate-x-1.5 group-hover:bg-brand-700 group-hover:text-white group-hover:ring-brand-700 group-focus-visible:translate-x-1.5 group-focus-visible:bg-brand-700 group-focus-visible:text-white motion-reduce:transform-none"
        >
          <ChevronRightIcon className="size-4" />
        </span>
      </span>
    </Link>
  );
}
