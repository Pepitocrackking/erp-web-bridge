"use client";

import { useState } from "react";
import { PUBLIC_ORDER_MAX_LINES } from "@erp-web-bridge/shared-types";
import { QuantityStepper } from "../../../components/store";
import { Button, CartIcon, notify } from "../../../components/ui";
import { parsePublicQuantity, publicCartScope } from "../../../lib/public-order";
import { useCart } from "../../../lib/use-cart";

export function PublicAddToCart({ slug, sku, name }: { slug: string; sku: string; name: string }) {
  const cart = useCart(publicCartScope(slug));
  const [quantity, setQuantity] = useState("1");
  const parsed = parsePublicQuantity(quantity);

  return (
    <form
      className="mt-3 flex items-center gap-2 border-t border-slate-100 pt-3"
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
      <QuantityStepper value={quantity} onChange={setQuantity} name={name} inputMode="numeric" />
      <Button
        type="submit"
        disabled={parsed === null}
        aria-label={`Agregar ${name} al pedido`}
        icon={<CartIcon className="size-4" />}
        className="h-9 min-w-0 flex-1 rounded-lg px-3 py-0 text-sm"
      >
        Agregar
      </Button>
    </form>
  );
}
