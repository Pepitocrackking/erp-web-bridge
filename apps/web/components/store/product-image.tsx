import { ImagePlaceholder } from "./image-placeholder";
import { RemoteProductImage } from "./remote-product-image";

/**
 * Imagen del producto o, si no tiene, un marcador bajo con su icono: un catálogo sin fotos no desperdicia media pantalla
 * en cuadros vacíos. Sin imagen es una pieza de servidor (nada que hidratar en cada tarjeta); solo con imagen entra el
 * componente de cliente, que además cambia al marcador si la URL no carga.
 */
export function ProductImage({ src, name }: { src?: string | null; name: string }) {
  if (src) return <RemoteProductImage src={src} name={name} />;
  return <ImagePlaceholder />;
}
