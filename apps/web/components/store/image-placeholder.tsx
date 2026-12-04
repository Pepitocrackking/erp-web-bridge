import { ProductIcon } from "../ui";

/** Marcador bajo, con el icono de producto, para el que no tiene imagen. */
export function ImagePlaceholder() {
  return (
    <div className="flex h-24 items-center justify-center bg-gradient-to-br from-slate-100 to-slate-200 text-slate-400">
      <ProductIcon aria-hidden="true" className="size-10" strokeWidth={1.25} />
      <span className="sr-only">Sin imagen</span>
    </div>
  );
}
