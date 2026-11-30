import { redirect } from "next/navigation";
import { ButtonLink } from "../../components/ui";
import { cartScope } from "../../lib/cart";
import { fetchMembershipChoice } from "../../lib/catalog";
import { createClient } from "../../lib/supabase/server";
import { CartView } from "./cart-view";
import { OrgSwitcher } from "../org-switcher";
import { SignOutButton } from "../sign-out-button";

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
    <main className="mx-auto max-w-4xl p-4 sm:p-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Tu carrito</h1>
          <p className="text-sm text-slate-600">{membership.orgName}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <OrgSwitcher
            memberships={memberships}
            currentOrgId={membership.orgId}
            returnTo="/carrito"
          />
          <ButtonLink href="/catalogo" size="sm">
            Catálogo
          </ButtonLink>
          <ButtonLink href="/pedidos" size="sm">
            Mis pedidos
          </ButtonLink>
          <SignOutButton />
        </div>
      </header>
      <CartView userId={cartScope(user.id, membership.orgId)} orgName={membership.orgName} />
    </main>
  );
}
