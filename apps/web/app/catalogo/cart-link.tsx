"use client";

import { ButtonLink, CartIcon } from "../../components/ui";
import { useCart } from "../../lib/use-cart";

export function CartLink({ userId }: { userId: string }) {
  const { items } = useCart(userId);
  return (
    <ButtonLink
      href="/carrito"
      variant="secondary"
      size="sm"
      icon={<CartIcon className="size-4" />}
    >
      Carrito <span data-testid="cart-count">({items.length})</span>
    </ButtonLink>
  );
}
