import Link from "next/link";
import { ChevronRightIcon } from "../ui";
import { productCountLabel, storeInitial, storeTone } from "../../lib/store-theme";

/**
 * Tarjeta de una tienda en la portada. Todo el cuadro es el enlace a `/pedir/<slug>`. Al pasar el ratón (o enfocarla con
 * teclado) la tarjeta se eleva, una franja verde recorre el borde de arriba, el icono crece y gira un poco y la flecha
 * se adelanta. Con «reducir movimiento» no se desplaza nada: solo cambia el borde.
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
      className="store-rise group relative flex h-full flex-col gap-4 overflow-hidden rounded-2xl bg-white p-5 shadow-(--shadow-card) ring-1 ring-slate-200 transition duration-300 ease-out hover:-translate-y-1.5 hover:shadow-(--shadow-card-hover) hover:ring-brand-600 focus-visible:-translate-y-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700 motion-reduce:transition-none motion-reduce:hover:translate-y-0 motion-reduce:focus-visible:translate-y-0"
    >
      <span
        aria-hidden="true"
        className="absolute inset-x-0 top-0 h-1 origin-left scale-x-0 bg-gradient-to-r from-brand-600 to-teal-600 transition-transform duration-500 ease-out group-hover:scale-x-100 group-focus-visible:scale-x-100 motion-reduce:scale-x-100"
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
      <span className="mt-auto inline-flex items-center gap-1 text-sm font-semibold text-brand-800">
        Hacer un pedido
        <ChevronRightIcon
          aria-hidden="true"
          className="size-4 transition-transform duration-300 ease-out group-hover:translate-x-1.5 group-focus-visible:translate-x-1.5 motion-reduce:transform-none"
        />
      </span>
    </Link>
  );
}
