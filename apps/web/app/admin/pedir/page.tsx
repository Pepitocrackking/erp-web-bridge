import Link from "next/link";
import { redirect } from "next/navigation";
import { fetchMembershipChoice } from "../../../lib/catalog";
import { createClient } from "../../../lib/supabase/server";
import { SignOutButton } from "../../sign-out-button";
import { StaffOrderForm } from "./staff-order-form";

export const metadata = { title: "Pedir por un cliente · ERP Web Bridge" };

export default async function StaffOrderPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { current: membership } = await fetchMembershipChoice(supabase, user.id);
  if (!membership) redirect("/acceso");
  if (membership.role === "customer") redirect("/catalogo");

  // Si la tienda ya recibe pedidos públicos, se le recuerda al vendedor que un cliente nuevo puede pedir solo.
  const { data: slugRow } = await supabase
    .from("organizations")
    .select("slug")
    .eq("id", membership.orgId)
    .single();
  const { data: settings } = await supabase
    .from("public_order_settings")
    .select("enabled")
    .eq("org_id", membership.orgId)
    .maybeSingle();
  const publicHref = settings?.enabled && slugRow ? `/pedir/${slugRow.slug}` : null;

  return (
    <main className="mx-auto max-w-4xl p-4 sm:p-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Pedir por un cliente</h1>
          <p className="text-sm text-slate-700">
            {membership.orgName}. El pedido queda a nombre del cliente y baja al ERP como borrador;
            no se valida su crédito.
          </p>
        </div>
        <nav className="flex flex-wrap items-center gap-2">
          <Link href="/admin" className="text-sm underline">
            ← Panel
          </Link>
          <SignOutButton />
        </nav>
      </header>
      <StaffOrderForm publicHref={publicHref} />
    </main>
  );
}
