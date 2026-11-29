import Link from "next/link";
import { redirect } from "next/navigation";
import { fetchMembership } from "../../../lib/catalog";
import { SOURCE_LABEL, fetchMyRecipient } from "../../../lib/notifications";
import { createClient } from "../../../lib/supabase/server";
import { SignOutButton } from "../../sign-out-button";
import { revokeMyConsent, saveMyPhone } from "./actions";

export const metadata = { title: "Avisos por WhatsApp · ERP Web Bridge" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const fmt = (iso: string) =>
  new Date(iso).toLocaleString("es-VE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Caracas",
  });

export default async function MyNotificationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const membership = await fetchMembership(supabase, user.id);
  if (!membership) redirect("/acceso");
  if (membership.role !== "customer") redirect("/admin");

  const params = await searchParams;
  const ok = one(params.ok);
  const error = one(params.error);
  const mine = await fetchMyRecipient(supabase, membership.orgId, user.id);
  const active = mine !== null && mine.revokedAt === null;

  return (
    <main className="mx-auto flex max-w-lg flex-col gap-6 p-6">
      <header className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Avisos por WhatsApp</h1>
          <p className="text-sm text-slate-600">{membership.orgName}</p>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <Link href="/catalogo" className="underline">
            Catálogo
          </Link>
          <SignOutButton className="underline" />
        </div>
      </header>

      {ok && (
        <p role="status" className="rounded bg-emerald-50 p-3 text-sm text-emerald-800">
          {ok}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}

      <p className="text-sm text-slate-700">
        Si quieres, te escribimos por WhatsApp cuando recibamos tu pedido, cuando llegue al sistema
        del comercio o si no pudimos procesarlo. Solo esos avisos: nada de publicidad. Puedes
        retirar tu consentimiento cuando quieras.
      </p>

      {mine && (
        <section
          aria-label="Tu estado"
          data-testid="my-wa-state"
          data-active={active ? "true" : "false"}
          className="rounded border border-slate-200 p-3 text-sm"
        >
          <p className="font-medium">
            {active ? "Recibes avisos" : "No recibes avisos"} · {mine.phone}
          </p>
          <p className="text-slate-600">
            {SOURCE_LABEL[mine.consentSource]} · {fmt(mine.consentAt)}
            {mine.revokedAt ? ` · retirado el ${fmt(mine.revokedAt)}` : ""}
          </p>
        </section>
      )}

      <form action={saveMyPhone} className="flex flex-col gap-4">
        <label className="flex flex-col gap-1 text-sm font-medium">
          Tu teléfono de WhatsApp (con código de país)
          <input
            name="phone"
            required
            defaultValue={mine?.phone ?? ""}
            placeholder="+58 414 1234567"
            className="rounded border border-slate-300 px-3 py-2 text-base font-normal"
          />
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="consent" className="mt-1" />
          <span>
            Acepto que {membership.orgName} me escriba a este número por WhatsApp para avisarme del
            estado de mis pedidos.
          </span>
        </label>
        <button
          type="submit"
          className="rounded bg-emerald-700 px-4 py-2 font-medium text-white hover:bg-emerald-800"
        >
          {active ? "Cambiar mi teléfono" : "Quiero recibir avisos"}
        </button>
      </form>

      {active && (
        <form action={revokeMyConsent}>
          <button
            type="submit"
            className="rounded border border-red-700 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
          >
            Dejar de recibir avisos
          </button>
        </form>
      )}
    </main>
  );
}
