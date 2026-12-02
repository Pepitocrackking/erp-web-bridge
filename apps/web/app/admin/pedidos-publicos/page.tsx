import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import QRCode from "qrcode";
import { fetchMembershipChoice } from "../../../lib/catalog";
import { looksGeneric, publicStoreUrl } from "../../../lib/public-settings";
import { createClient } from "../../../lib/supabase/server";
import { Alert } from "../../../components/ui";
import { SignOutButton } from "../../sign-out-button";
import { savePublicOrderSettings } from "./actions";
import { CopyLink } from "./copy-link";

export const metadata = { title: "Pedidos públicos · ERP Web Bridge" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const field = "rounded border border-slate-500 px-3 py-2 text-base";

export default async function PublicOrdersSettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { current: membership } = await fetchMembershipChoice(supabase, user.id);
  if (!membership) redirect("/acceso");
  if (membership.role !== "owner" && membership.role !== "admin") redirect("/admin");

  const [{ data: settings }, { data: org }, { data: customers }] = await Promise.all([
    supabase
      .from("public_order_settings")
      .select("enabled, customer_id, help_phone")
      .eq("org_id", membership.orgId)
      .maybeSingle(),
    supabase.from("organizations").select("slug").eq("id", membership.orgId).single(),
    supabase
      .from("b2b_customers")
      .select("id, erp_customer_code, business_name")
      .eq("org_id", membership.orgId)
      .eq("is_active", true)
      .order("business_name")
      .limit(500),
  ]);

  const list = [...(customers ?? [])].sort(
    (a, b) => Number(looksGeneric(b.business_name)) - Number(looksGeneric(a.business_name)),
  );

  const h = await headers();
  const proto =
    h.get("x-forwarded-proto") ?? (process.env.NODE_ENV === "production" ? "https" : "http");
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const url = org ? publicStoreUrl(`${proto}://${host}`, org.slug) : null;
  const qr =
    settings?.enabled && url
      ? await QRCode.toString(url, {
          type: "svg",
          margin: 2,
          width: 240,
          errorCorrectionLevel: "M",
        })
      : null;
  const error = one(sp.error);

  return (
    <main className="mx-auto max-w-3xl p-4 sm:p-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Pedidos públicos</h1>
          <p className="text-sm text-slate-700">
            Tus clientes (y quien no lo es) arman su pedido en una página, sin crear cuenta. El
            pedido baja al ERP como borrador y se paga al retirarlo.
          </p>
        </div>
        <nav className="flex flex-wrap items-center gap-2">
          <Link href="/admin" className="text-sm underline">
            ← Panel
          </Link>
          <SignOutButton />
        </nav>
      </header>

      {one(sp.ok) && (
        <Alert tone="success" className="mb-4" data-testid="settings-ok">
          Ajustes guardados.
        </Alert>
      )}
      {error && (
        <Alert tone="error" className="mb-4" data-testid="settings-error">
          {error}
        </Alert>
      )}

      <form
        action={savePublicOrderSettings}
        className="flex flex-col gap-5"
        data-testid="settings-form"
      >
        <label className="flex items-center gap-3 text-base font-medium">
          <input
            type="checkbox"
            name="enabled"
            defaultChecked={settings?.enabled ?? false}
            className="size-5"
          />
          Recibir pedidos por la página pública
        </label>

        <div className="flex flex-col gap-1">
          <label htmlFor="customer_id" className="text-sm font-medium">
            Cliente del ERP para quien no es cliente («consumidor final»)
          </label>
          <select
            id="customer_id"
            name="customer_id"
            defaultValue={settings?.customer_id ?? ""}
            className={field}
          >
            <option value="">— Elige un cliente —</option>
            {list.map((c) => (
              <option key={c.id} value={c.id}>
                {c.business_name} ({c.erp_customer_code})
              </option>
            ))}
          </select>
          <p className="text-xs text-slate-700">
            Los pedidos de personas que no son clientes se anotan a este cliente, con su nombre,
            cédula y teléfono en las notas. Sus precios son los de esta página para todos.
          </p>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="help_phone" className="text-sm font-medium">
            WhatsApp de la tienda para «¿Necesitas ayuda?» (opcional)
          </label>
          <input
            id="help_phone"
            name="help_phone"
            type="tel"
            defaultValue={settings?.help_phone ?? ""}
            maxLength={30}
            autoComplete="off"
            placeholder="0286-9234567"
            className={field}
          />
        </div>

        <div>
          <button
            type="submit"
            className="rounded bg-brand-700 px-5 py-2 font-medium text-white hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
          >
            Guardar
          </button>
        </div>
      </form>

      {settings?.enabled && url && qr && (
        <section
          aria-labelledby="share"
          className="mt-10 rounded-lg border border-slate-300 p-5"
          data-testid="share"
        >
          <h2 id="share" className="text-lg font-semibold">
            Compártelo con tus clientes
          </h2>
          <p
            className="mt-2 break-all rounded bg-slate-100 p-2 font-mono text-sm"
            data-testid="public-url"
          >
            {url}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <CopyLink url={url} />
            <a href={url} target="_blank" rel="noopener noreferrer" className="text-sm underline">
              Abrir la página
            </a>
          </div>
          <div
            role="img"
            aria-label={`Código QR que abre ${url}`}
            data-testid="public-qr"
            className="mt-4 inline-block rounded border border-slate-300 bg-white p-2"
            dangerouslySetInnerHTML={{ __html: qr }}
          />
          <p className="mt-2 text-xs text-slate-700">
            Imprime el QR y pégalo en el mostrador, o mándalo por WhatsApp.
          </p>
        </section>
      )}
    </main>
  );
}
