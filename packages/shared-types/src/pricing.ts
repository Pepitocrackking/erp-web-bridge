/**
 * Motor de precios: única fuente de verdad de «cuánto cuesta una unidad de este producto para
 * este cliente y esta cantidad».
 *
 * Reglas (decididas en la Fase 10):
 *  1. El punto de partida es el precio del producto en la lista del cliente
 *     (`product_prices`); si la lista no tiene precio para él, el precio base (`products.price_usd`).
 *  2. Los tramos por volumen (`product_price_tiers`) pertenecen a una lista. Gana el tramo de
 *     mayor `minQuantity` que no pase de la cantidad pedida (el umbral es inclusive) y su precio
 *     reemplaza al de partida.
 *  3. Un cliente sin lista usa el precio base y ningún tramo.
 *
 * La API lo usa como autoridad al crear pedidos; la web, para cotizar y mostrar cuánto falta
 * para el siguiente tramo. Es una función pura: quien la llama carga los datos (ya filtrados por
 * la lista del cliente) y no hay acceso a la base aquí.
 */

/** Un tramo de una lista: desde `minQuantity` unidades (inclusive), el unitario es `priceUsd`. */
export interface PriceTier {
  minQuantity: number;
  priceUsd: number;
}

/** Lo que el motor necesita saber de un producto para un cliente concreto. */
export interface ProductPricing {
  /** `products.price_usd`. */
  basePriceUsd: number;
  /** Precio del producto en la lista del cliente; `null` o ausente si la lista no lo define. */
  listPriceUsd?: number | null;
  /** Tramos del producto en la lista del cliente (en cualquier orden). */
  tiers: readonly PriceTier[];
}

export type PriceSource = "base" | "list" | "tier";

/** El siguiente tramo por alcanzar y cuántas unidades faltan. */
export interface NextTier extends PriceTier {
  missingQuantity: number;
}

export interface ResolvedPrice {
  /** Precio unitario que se cobra. */
  unitPriceUsd: number;
  /** De dónde sale: `base`, `list` (lista del cliente) o `tier` (tramo por volumen). */
  source: PriceSource;
  /** Precio unitario sin tramo (el de la lista o el base): sirve para mostrar el ahorro. */
  listPriceUsd: number;
  /** Tramo aplicado, si lo hay. */
  appliedTier: PriceTier | null;
  /** Primer tramo que aún no se alcanza, si lo hay. */
  nextTier: NextTier | null;
}

/** Las cantidades y umbrales tienen como mucho 2 decimales (NUMERIC(12,2)): se comparan en centésimas. */
const QUANTITY_SCALE = 100;
const MAX_USD = 1e12;

function assertPrice(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0 || value > MAX_USD) {
    throw new RangeError(`${label} no válido: ${value}`);
  }
}

const hundredths = (quantity: number): number => Math.round(quantity * QUANTITY_SCALE);

/** Calcula el precio unitario de `quantity` unidades. Lanza RangeError ante datos incoherentes. */
export function resolveUnitPrice(pricing: ProductPricing, quantity: number): ResolvedPrice {
  if (!Number.isFinite(quantity) || hundredths(quantity) <= 0) {
    throw new RangeError(`Cantidad no válida: ${quantity}`);
  }
  assertPrice(pricing.basePriceUsd, "Precio base");
  const hasList = pricing.listPriceUsd !== null && pricing.listPriceUsd !== undefined;
  if (hasList) assertPrice(pricing.listPriceUsd as number, "Precio de lista");

  const sorted = pricing.tiers
    .map((t) => {
      assertPrice(t.priceUsd, "Precio del tramo");
      const min = hundredths(t.minQuantity);
      if (!Number.isFinite(t.minQuantity) || min <= 0) {
        throw new RangeError(`Cantidad mínima del tramo no válida: ${t.minQuantity}`);
      }
      return { tier: { minQuantity: t.minQuantity, priceUsd: t.priceUsd }, min };
    })
    .sort((a, b) => a.min - b.min);
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]!.min === sorted[i - 1]!.min) {
      throw new RangeError(
        `Tramos repetidos para la cantidad mínima ${sorted[i]!.tier.minQuantity}`,
      );
    }
  }

  const wanted = hundredths(quantity);
  let applied: PriceTier | null = null;
  let next: NextTier | null = null;
  for (const { tier, min } of sorted) {
    if (min <= wanted) {
      applied = tier;
    } else {
      next = { ...tier, missingQuantity: (min - wanted) / QUANTITY_SCALE };
      break;
    }
  }

  const listPriceUsd = hasList ? (pricing.listPriceUsd as number) : pricing.basePriceUsd;
  if (applied) {
    return {
      unitPriceUsd: applied.priceUsd,
      source: "tier",
      listPriceUsd,
      appliedTier: applied,
      nextTier: next,
    };
  }
  return {
    unitPriceUsd: listPriceUsd,
    source: hasList ? "list" : "base",
    listPriceUsd,
    appliedTier: null,
    nextTier: next,
  };
}
