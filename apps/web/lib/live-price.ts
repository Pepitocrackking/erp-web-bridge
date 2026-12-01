import {
  ORDER_MAX_QUANTITY,
  formatUsd,
  lineTotalUsd,
  resolveUnitPrice,
  usdToBs,
  type ProductPricing,
} from "@erp-web-bridge/shared-types";

/**
 * Cantidad que escribió el usuario: entero de 1 a `ORDER_MAX_QUANTITY` o `null`.
 * Es lo que acepta la API al crear el pedido; todo lo demás (vacío, decimales, notación
 * científica, texto) se trata como «aún no hay cantidad», sin lanzar errores.
 */
export function parseQuantityInput(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const quantity = Number(trimmed);
  return quantity >= 1 && quantity <= ORDER_MAX_QUANTITY ? quantity : null;
}

export interface LiveQuote {
  quantity: number;
  unitUsd: number;
  unitBs: number;
  lineUsd: number;
  lineBs: number;
  /** «Con 10 unidades pagas $ 4,02 c/u: ahorras $ X» cuando ya rige un tramo que abarata. */
  appliedNote: string | null;
  /** «Compra N más y paga $ X c/u» cuando aún hay un tramo por alcanzar. */
  nextNote: string | null;
}

const qtyText = (n: number) => String(n).replace(".", ",");

/**
 * Cotización instantánea de una tarjeta del catálogo para la cantidad escrita. Usa el mismo
 * motor (`resolveUnitPrice`) y el mismo total de línea (`lineTotalUsd`) que el carrito y la API,
 * que sigue siendo la autoridad al crear el pedido. Devuelve `null` si la cantidad no es válida.
 */
export function liveQuote(
  pricing: ProductPricing,
  rateBs: number,
  quantityText: string,
): LiveQuote | null {
  const quantity = parseQuantityInput(quantityText);
  if (quantity === null) return null;

  const price = resolveUnitPrice(pricing, quantity);
  const lineUsd = lineTotalUsd(price.unitPriceUsd, quantity);
  const savingCents =
    (Math.round(price.listPriceUsd * 100) - Math.round(price.unitPriceUsd * 100)) * quantity;

  return {
    quantity,
    unitUsd: price.unitPriceUsd,
    unitBs: usdToBs(price.unitPriceUsd, rateBs),
    lineUsd,
    lineBs: usdToBs(lineUsd, rateBs),
    appliedNote:
      price.source === "tier" && savingCents > 0
        ? `Con ${qtyText(quantity)} unidades pagas ${formatUsd(price.unitPriceUsd)} c/u: ahorras ${formatUsd(savingCents / 100)}`
        : null,
    nextNote: price.nextTier
      ? `Compra ${qtyText(price.nextTier.missingQuantity)} más y paga ${formatUsd(price.nextTier.priceUsd)} c/u`
      : null,
  };
}
