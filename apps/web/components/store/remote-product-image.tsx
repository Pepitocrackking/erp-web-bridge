"use client";

import { useState } from "react";
import { ImagePlaceholder } from "./image-placeholder";

/** Imagen de una URL externa que gestiona el panel (`<img>` evita configurar dominios en Next); si no carga, el marcador. */
export function RemoteProductImage({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <ImagePlaceholder />;
  return (
    <div className="aspect-[4/3] overflow-hidden bg-slate-100">
      <img
        src={src}
        alt={name}
        loading="lazy"
        // Si falló antes de hidratar, onError ya pasó: se comprueba al montar.
        ref={(img) => {
          if (img?.complete && img.naturalWidth === 0) setFailed(true);
        }}
        onError={() => setFailed(true)}
        className="h-full w-full object-cover"
      />
    </div>
  );
}
