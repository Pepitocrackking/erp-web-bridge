"use client";

import { useState } from "react";
import { ProductIcon } from "../ui";

/**
 * Imagen del producto o, si no tiene (o su URL no carga), un marcador bajo con su icono: un catálogo sin fotos no
 * desperdicia media pantalla en cuadros vacíos. Las imágenes son URLs externas que gestiona el panel: `<img>` evita
 * configurar dominios en Next.
 */
export function ProductImage({ src, name }: { src?: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  if (src && !failed) {
    return (
      <div className="aspect-[4/3] overflow-hidden bg-slate-100">
        <img
          src={src}
          alt={name}
          loading="lazy"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }
  return (
    <div className="flex h-24 items-center justify-center bg-gradient-to-br from-slate-100 to-slate-200 text-slate-400">
      <ProductIcon aria-hidden="true" className="size-10" strokeWidth={1.25} />
      <span className="sr-only">Sin imagen</span>
    </div>
  );
}
