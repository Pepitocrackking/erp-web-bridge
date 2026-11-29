import {
  formatUsd,
  lineTotalUsd,
  sumUsd,
  usdToBs,
  type NextTier,
  type PriceSource,
} from "@erp-web-bridge/shared-types";
import type { CartItem } from "./cart";
import { resolveRowPrice, type ProductRow } from "./catalog";

export interface CreditInfo {
  limitUsd: number;
  debtUsd: number;
  /** Pedidos web que aún no son deuda en el ERP (pendientes de enviar o enviados). */
  pendingUsd: number;
  availableUsd: number;
}

export interface QuoteLine {
  sku: string;
  name: string;
  quantity: number;
  unitUsd: number;
  unitBs: number;
  /** De dónde sale el unitario: precio base, lista del comprador o tramo por volumen. */
  priceSource: PriceSource;
  /** Precio unitario sin el tramo (lista o base): con `unitUsd` da el ahorro por volumen. */
  listUnitUsd: number;
  /** Siguiente tramo por alcanzar y cuántas unidades faltan; null si no hay o ya está en el último. */
  nextTier: NextTier | null;
  lineUsd: number;
  lineBs: number;
  /** Aviso (no bloqueante) si se pide más de lo que hay en existencia. */
  stockWarning: string | null;
}

export interface Quote {
  lines: QuoteLine[];
  /** SKU del carrito que ya no existen o están inactivos: el pedido no puede enviarse con ellos. */
  unavailableSkus: string[];
  totalUsd: number;
  totalBs: number;
  rateBs: number;
  credit: CreditInfo;
  exceedsCredit: boolean;
  /** Cuánto se pasa del crédito disponible (0 si no se pasa). */
  overByUsd: number;
}

/** Crédito disponible = límite - deuda - pedidos pendientes, nunca negativo. Todo en centavos. */
export function creditInfo(limitUsd: number, debtUsd: number, pendingUsd: number): CreditInfo {
  const availableCents =
    Math.round(limitUsd * 100) - Math.round(debtUsd * 100) - Math.round(pendingUsd * 100);
  return { limitUsd, debtUsd, pendingUsd, availableUsd: Math.max(availableCents, 0) / 100 };
}

/**
 * Cotización de un carrito con precios de la lista del comprador. Es informativa: el servidor
 * (API) vuelve a calcular precios y crédito al crear el pedido y es quien decide.
 * El crédito se pasa cuando total > disponible, igual que la API (deuda + pendientes + total <= límite).
 */
export function buildQuote(input: {
  items: CartItem[];
  rows: ProductRow[];
  rateBs: number;
  credit: CreditInfo;
}): Quote {
  const bySku = new Map(input.rows.map((r) => [r.erp_sku, r]));
  const lines: QuoteLine[] = [];
  const unavailableSkus: string[] = [];

  for (const item of input.items) {
    const row = bySku.get(item.sku);
    if (!row) {
      unavailableSkus.push(item.sku);
      continue;
    }
    // Mismo motor que la API: lista del comprador + tramo por volumen para ESTA cantidad.
    const price = resolveRowPrice("customer", row, item.quantity);
    const lineUsd = lineTotalUsd(price.unitPriceUsd, item.quantity);
    const stock = Number(row.stock);
    lines.push({
      sku: item.sku,
      name: row.name,
      quantity: item.quantity,
      unitUsd: price.unitPriceUsd,
      unitBs: usdToBs(price.unitPriceUsd, input.rateBs),
      priceSource: price.source,
      listUnitUsd: price.listPriceUsd,
      nextTier: price.nextTier,
      lineUsd,
      lineBs: usdToBs(lineUsd, input.rateBs),
      stockWarning:
        item.quantity > stock
          ? stock <= 0
            ? "Agotado"
            : `Solo hay ${String(stock).replace(".", ",")} en existencia`
          : null,
    });
  }

  const totalUsd = sumUsd(lines.map((l) => l.lineUsd));
  const overCents = Math.round(totalUsd * 100) - Math.round(input.credit.availableUsd * 100);
  return {
    lines,
    unavailableSkus,
    totalUsd,
    totalBs: usdToBs(totalUsd, input.rateBs),
    rateBs: input.rateBs,
    credit: input.credit,
    exceedsCredit: overCents > 0,
    overByUsd: Math.max(overCents, 0) / 100,
  };
}

const qtyText = (n: number) => String(n).replace(".", ",");

export interface TierNotes {
  /** «Precio por volumen: ahorras $ X por unidad» cuando ya se aplica un tramo. */
  applied: string | null;
  /** «Compra N más y paga $ X c/u» cuando falta poco para el siguiente tramo. */
  next: string | null;
}

/** Textos que explican el tramo de una línea del carrito y cuánto falta para el siguiente. */
export function tierNotes(line: QuoteLine): TierNotes {
  const savingCents = Math.round(line.listUnitUsd * 100) - Math.round(line.unitUsd * 100);
  return {
    applied:
      line.priceSource === "tier" && savingCents > 0
        ? `Precio por volumen: ahorras ${formatUsd(savingCents / 100)} por unidad`
        : line.priceSource === "tier"
          ? "Precio por volumen aplicado"
          : null,
    next: line.nextTier
      ? `Compra ${qtyText(line.nextTier.missingQuantity)} más y paga ${formatUsd(line.nextTier.priceUsd)} c/u`
      : null,
  };
}
