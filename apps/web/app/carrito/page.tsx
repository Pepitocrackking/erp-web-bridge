import { redirect } from "next/navigation";
import { ButtonLink, ChevronLeftIcon } from "../../components/ui";
import { cartScope } from "../../lib/cart";
import { fetchMembershipChoice } from "../../lib/catalog";
import { createClient } from "../../lib/supabase/server";
import { CartView } from "./cart-view";
import { BuyerHeader } from "../buyer-header";

export const metadata = { title: "Carrito · ERP Web Bridge" };

export default async function CartPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { current: membership, all: memberships } = await fetchMembershipChoice(supabase, user.id);
  if (!membership) redirect("/acceso");
  // Solo los compradores hacen pedidos; el personal no tiene carrito.
  if (membership.role !== "customer") redirect("/catalogo");

  return (
    <>
      <BuyerHeader
        userId={user.id}
        membership={membership}
        memberships={memberships}
        returnTo="/carrito"
        nameAs="p"
      />
      <main className="mx-auto max-w-4xl px-3 py-5 sm:px-8">
        <div className="mb-5">
          <ButtonLink
            href="/catalogo"
            size="sm"
            icon={<ChevronLeftIcon className="size-4" />}
            className="-ml-3"
          >
            Volver al catálogo
          </ButtonLink>
          <h1 className="mt-1 text-2xl font-bold">Tu carrito</h1>
          <p className="text-sm text-ink-muted">{membership.orgName}</p>
        </div>
        <CartView userId={cartScope(user.id, membership.orgId)} orgName={membership.orgName} />
      </main>
    </>
  );
}
