"use client";

import { useState } from "react";
import { PUBLIC_ORDER_MAX_LINES } from "@erp-web-bridge/shared-types";
import { AddIcon, Button, notify } from "../../../components/ui";
import { parsePublicQuantity, publicCartScope } from "../../../lib/public-order";
import { useCart } from "../../../lib/use-cart";

export function PublicAddToCart({ slug, sku, name }: { slug: string; sku: string; name: string }) {
  const cart = useCart(publicCartScope(slug));
  const [quantity, setQuantity] = useState("1");
  const parsed = parsePublicQuantity(quantity);

  return (
    <form
      className="mt-3 flex items-center gap-2 border-t border-slate-200 pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (parsed === null) return;
        const isNew = !cart.items.some((i) => i.sku === sku);
        if (isNew && cart.items.length >= PUBLIC_ORDER_MAX_LINES) {
          notify.error(`Un pedido admite hasta ${PUBLIC_ORDER_MAX_LINES} productos distintos.`);
          return;
        }
        cart.add(sku, parsed);
        notify.success(`Agregado: ${parsed} × ${name}`);
      }}
    >
      <input
        type="number"
        inputMode="numeric"
        min={1}
        step={1}
        value={quantity}
        onChange={(e) => setQuantity(e.target.value)}
        aria-label={`Cantidad de ${name}`}
        className="w-20 rounded border border-slate-400 px-2 py-1.5 text-sm"
      />
      <Button
        type="submit"
        size="sm"
        disabled={parsed === null}
        aria-label={`Agregar ${name} al pedido`}
        icon={<AddIcon className="size-4" />}
      >
        Agregar
      </Button>
    </form>
  );
}
