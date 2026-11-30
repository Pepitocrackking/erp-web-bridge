"use client";

import { useState } from "react";
import { formatBs, formatUsd, type ProductPricing } from "@erp-web-bridge/shared-types";
import { liveQuote, parseQuantityInput } from "../../lib/live-price";
import { useCart } from "../../lib/use-cart";

export function AddToCart({
  userId,
  sku,
  name,
  pricing,
  rateBs,
  disabled,
}: {
  userId: string;
  sku: string;
  name: string;
  pricing: ProductPricing;
  rateBs: number;
  disabled?: boolean;
}) {
  const cart = useCart(userId);
  const [quantity, setQuantity] = useState("1");
  const [added, setAdded] = useState(false);

  const parsed = parseQuantityInput(quantity);
  const valid = parsed !== null;
  // Cotización instantánea: la API vuelve a calcular el precio al crear el pedido.
  const quote = liveQuote(pricing, rateBs, quantity);

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (parsed === null || disabled) return;
        cart.add(sku, parsed);
        setAdded(true);
        window.setTimeout(() => setAdded(false), 1500);
      }}
    >
      <div className="flex items-center gap-2">
        <input
          type="number"
          min={1}
          step={1}
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
          aria-label={`Cantidad de ${name}`}
          disabled={disabled}
          className="w-20 rounded border border-slate-300 px-2 py-1 text-sm"
        />
        <button
          type="submit"
          disabled={disabled || !valid}
          aria-label={`Agregar ${name} al carrito`}
          className="rounded bg-emerald-700 px-3 py-1 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
        >
          Agregar
        </button>
        <span role="status" className="text-xs text-emerald-800">
          {added ? "Agregado" : ""}
        </span>
      </div>
      {/* Región en vivo: anuncia el nuevo total al cambiar la cantidad sin robar el foco. */}
      <div
        aria-live="polite"
        data-testid="live-quote"
        className="min-h-[2.75rem] text-xs text-slate-700"
      >
        {quote && !disabled && (
          <>
            <p>
              <span data-testid="live-unit">{formatUsd(quote.unitUsd)}</span> c/u ·{" "}
              <strong className="text-sm text-slate-900" data-testid="live-total-usd">
                {formatUsd(quote.lineUsd)}
              </strong>{" "}
              (<span data-testid="live-total-bs">{formatBs(quote.lineBs)}</span>)
            </p>
            {quote.appliedNote && (
              <p className="text-emerald-800" data-testid="live-applied">
                {quote.appliedNote}
              </p>
            )}
            {quote.nextNote && (
              <p className="text-slate-600" data-testid="live-next">
                {quote.nextNote}
              </p>
            )}
          </>
        )}
      </div>
    </form>
  );
}
