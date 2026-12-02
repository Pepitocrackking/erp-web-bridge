"use client";

import { ButtonLink, CartIcon } from "../../../components/ui";
import { publicCartScope } from "../../../lib/public-order";
import { useCart } from "../../../lib/use-cart";

export function PublicCartLink({ slug }: { slug: string }) {
  const { items } = useCart(publicCartScope(slug));
  return (
    <ButtonLink
      href={`/pedir/${slug}/pedido`}
      variant="secondary"
      size="sm"
      icon={<CartIcon className="size-4" />}
      data-testid="cart-link"
    >
      Mi pedido <span data-testid="cart-count">({items.length})</span>
    </ButtonLink>
  );
}
