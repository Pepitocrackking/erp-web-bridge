import Link from "next/link";
import { redirect } from "next/navigation";
import { templateSpec } from "@erp-web-bridge/shared-types";
import { apiUrl } from "../../../lib/api-url";
import { fetchMembership } from "../../../lib/catalog";
import {
  LOG_PAGE_SIZE,
  SOURCE_LABEL,
  STATUS_LABEL,
  consentLabel,
  fetchLog,
  fetchNotificationSettings,
  fetchProviderStatus,
  fetchRecipients,
  fetchTemplates,
  logPhone,
} from "../../../lib/notifications";
import { createClient } from "../../../lib/supabase/server";
import { SignOutButton } from "../../sign-out-button";
import {
  addStaffRecipient,
  removeRecipient,
  resetTemplate,
  retryNotification,
  saveEnabled,
  saveTemplate,
  setStaffActive,
} from "./actions";
import { AutoRefresh } from "./auto-refresh";

export const metadata = { title: "Avisos por WhatsApp · ERP Web Bridge" };

const input = "rounded border border-slate-300 px-2 py-1.5 font-normal";
const primary =
  "rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700";
const secondary =
  "rounded border border-slate-400 px-3 py-1.5 text-sm font-medium hover:bg-slate-50";
const danger =
  "rounded border border-red-700 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const fmt = (iso: string) =>
  new Date(iso).toLocaleString("es-VE", {
    dateStyle: "short",
    timeStyle: "medium",
    timeZone: "America/Caracas",
  });

export default async function NotificationsPage({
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
  if (membership.role !== "owner" && membership.role !== "admin") redirect("/catalogo");

  const params = await searchParams;
  const ok = one(params.ok);
  const error = one(params.error);
  const page = Math.max(1, Number(one(params.page)) || 1);
  const {
    data: { session },
  } = await supabase.auth.getSession();

  const [settings, templates, recipients, log, provider] = await Promise.all([
    fetchNotificationSettings(supabase, membership.orgId),
    fetchTemplates(supabase, membership.orgId),
    fetchRecipients(supabase, membership.orgId),
    fetchLog(supabase, membership.orgId, page),
    session
      ? fetchProviderStatus(apiUrl(), membership.orgId, session.access_token)
      : Promise.resolve(null),
  ]);
  const staff = recipients.filter((r) => r.kind === "staff");
  const buyers = recipients.filter((r) => r.kind === "customer");
  const pages = Math.max(1, Math.ceil(log.total / LOG_PAGE_SIZE));
  const pageCtx = <input type="hidden" name="page" value={page} />;

  return (
    <main className="mx-auto max-w-5xl p-4 sm:p-8">
      <AutoRefresh />
      <header className="mb-6 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Avisos por WhatsApp</h1>
          <p className="text-sm text-slate-600">{membership.orgName}</p>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <Link href="/admin" className="underline">
            Panel
          </Link>
          <Link href="/catalogo" className="underline">
            Ir al catálogo
          </Link>
          <SignOutButton className="underline" />
        </div>
      </header>

      {ok && (
        <p role="status" className="mb-4 rounded bg-emerald-50 p-3 text-sm text-emerald-800">
          {ok}
        </p>
      )}
      {error && (
        <p role="alert" className="mb-4 rounded bg-red-50 p-3 text-sm text-red-800">
          {error}
        </p>
      )}

      <section aria-labelledby="estado" className="mb-10">
        <h2 id="estado" className="mb-2 text-lg font-semibold">
          Estado
        </h2>
        <p
          data-testid="wa-provider"
          data-configured={provider?.configured ? "true" : "false"}
          className={`mb-3 rounded p-3 text-sm ${provider?.configured ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}
        >
          {provider?.configured
            ? `Proveedor conectado (${provider.host}).`
            : "El proveedor de WhatsApp no está configurado en la API: los avisos esperan en la cola y caducan si tardan demasiado. Quien opera la plataforma debe definir WHATSAPP_PHONE_NUMBER_ID y WHATSAPP_ACCESS_TOKEN."}
        </p>
        <form action={saveEnabled} className="flex flex-wrap items-center gap-3">
          {pageCtx}
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" name="enabled" defaultChecked={settings.enabled} />
            Enviar avisos por WhatsApp
          </label>
          <button type="submit" className={primary}>
            Guardar
          </button>
          <span data-testid="wa-enabled" className="text-sm text-slate-600">
            {settings.enabled ? "Activados" : "Apagados"}
          </span>
        </form>
        <p className="mt-2 text-sm text-slate-600">
          Solo se escribe a quien dio su consentimiento. Los avisos que no se pueden enviar en 24
          horas caducan.
        </p>
      </section>

      <section aria-labelledby="plantillas" className="mb-10">
        <h2 id="plantillas" className="mb-2 text-lg font-semibold">
          Plantillas
        </h2>
        <p className="mb-3 text-sm text-slate-600">
          WhatsApp solo permite iniciar una conversación con plantillas que Meta haya aprobado. Crea
          cada una en tu cuenta de WhatsApp Business con el texto de abajo (los {"{{n}}"} son los
          datos que se rellenan) y escribe aquí el nombre con el que quedó aprobada.
        </p>
        <ul className="flex flex-col gap-3">
          {templates.map((t) => (
            <li
              key={t.spec.key}
              data-testid={`wa-template-${t.spec.key}`}
              className="rounded border border-slate-200 p-3"
            >
              <p className="font-medium">{t.spec.label}</p>
              <p className="mb-2 text-sm text-slate-600">
                «{t.spec.body}» <span className="text-xs">(datos: {t.spec.params.join(", ")})</span>
              </p>
              <form action={saveTemplate} className="flex flex-wrap items-end gap-3 text-sm">
                {pageCtx}
                <input type="hidden" name="templateKey" value={t.spec.key} />
                <label className="flex flex-col gap-1 font-medium">
                  Nombre en Meta
                  <input
                    name="name"
                    defaultValue={t.templateName}
                    required
                    className={`${input} w-64`}
                  />
                </label>
                <label className="flex flex-col gap-1 font-medium">
                  Idioma
                  <input
                    name="language"
                    defaultValue={t.language}
                    required
                    className={`${input} w-20`}
                  />
                </label>
                <label className="flex items-center gap-2 font-medium">
                  <input type="checkbox" name="enabled" defaultChecked={t.enabled} />
                  Activa
                </label>
                <button type="submit" className={primary}>
                  Guardar
                </button>
                {t.custom && (
                  <button type="submit" formAction={resetTemplate} className={secondary}>
                    Restaurar
                  </button>
                )}
              </form>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="personal" className="mb-10">
        <h2 id="personal" className="mb-2 text-lg font-semibold">
          Destinatarios del personal
        </h2>
        <p className="mb-3 text-sm text-slate-600">
          Reciben los avisos internos: pedido nuevo, pedido rechazado por el ERP y agente sin
          conexión.
        </p>
        <ul className="mb-4 flex flex-col gap-2">
          {staff.length === 0 && (
            <li className="text-sm text-slate-600">Todavía no hay destinatarios.</li>
          )}
          {staff.map((r) => (
            <li
              key={r.id}
              data-testid="wa-recipient"
              data-kind="staff"
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-3 text-sm"
            >
              <div>
                <p className="font-medium">
                  {r.label ?? "Sin nombre"} · {r.phone}
                </p>
                <p className="text-slate-600">
                  {consentLabel(r)} · {SOURCE_LABEL[r.consentSource]} · {fmt(r.consentAt)}
                </p>
              </div>
              <div className="flex gap-2">
                <form action={setStaffActive}>
                  {pageCtx}
                  <input type="hidden" name="id" value={r.id} />
                  <input type="hidden" name="active" value={r.revokedAt ? "1" : "0"} />
                  <button type="submit" className={secondary}>
                    {r.revokedAt ? "Reanudar" : "Pausar"}
                  </button>
                </form>
                <form action={removeRecipient}>
                  {pageCtx}
                  <input type="hidden" name="id" value={r.id} />
                  <button type="submit" className={danger}>
                    Quitar
                  </button>
                </form>
              </div>
            </li>
          ))}
        </ul>
        <form action={addStaffRecipient} className="flex flex-wrap items-end gap-3 text-sm">
          {pageCtx}
          <label className="flex flex-col gap-1 font-medium">
            Nombre
            <input name="label" maxLength={100} className={`${input} w-48`} />
          </label>
          <label className="flex flex-col gap-1 font-medium">
            Teléfono (con código de país)
            <input
              name="phone"
              required
              placeholder="+58 414 1234567"
              className={`${input} w-56`}
            />
          </label>
          <label className="flex items-center gap-2 font-medium">
            <input type="checkbox" name="consent" />
            Esta persona aceptó recibir avisos
          </label>
          <button type="submit" className={primary}>
            Agregar
          </button>
        </form>
      </section>

      <section aria-labelledby="compradores" className="mb-10">
        <h2 id="compradores" className="mb-2 text-lg font-semibold">
          Compradores que aceptaron avisos
        </h2>
        <p className="mb-3 text-sm text-slate-600">
          Cada comprador da y retira su consentimiento por su cuenta (al pedir acceso o desde
          «Avisos por WhatsApp» en el catálogo). Reciben avisos de sus propios pedidos y de su
          acceso.
        </p>
        <ul className="flex flex-col gap-2">
          {buyers.length === 0 && <li className="text-sm text-slate-600">Todavía ninguno.</li>}
          {buyers.map((r) => (
            <li
              key={r.id}
              data-testid="wa-recipient"
              data-kind="customer"
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-3 text-sm"
            >
              <div>
                <p className="font-medium">
                  {r.customerName ?? "Cliente"} · {logPhone(r.phone)}
                </p>
                <p className="text-slate-600">
                  {consentLabel(r)} · {SOURCE_LABEL[r.consentSource]} · {fmt(r.consentAt)}
                </p>
              </div>
              <form action={removeRecipient}>
                {pageCtx}
                <input type="hidden" name="id" value={r.id} />
                <button type="submit" className={danger}>
                  Eliminar
                </button>
              </form>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="registro" className="mb-10">
        <h2 id="registro" className="mb-2 text-lg font-semibold">
          Registro de envíos
        </h2>
        <p className="mb-3 text-sm text-slate-600">
          Se actualiza solo. Los teléfonos se muestran parcialmente. {log.total} en total.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-300 text-slate-600">
                <th className="py-2 pr-3">Fecha</th>
                <th className="py-2 pr-3">Aviso</th>
                <th className="py-2 pr-3">Destinatario</th>
                <th className="py-2 pr-3">Estado</th>
                <th className="py-2 pr-3">Detalle</th>
                <th className="py-2" />
              </tr>
            </thead>
            <tbody>
              {log.rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-3 text-slate-600">
                    Todavía no se ha enviado ningún aviso.
                  </td>
                </tr>
              )}
              {log.rows.map((r) => {
                const s = STATUS_LABEL[r.status];
                return (
                  <tr
                    key={r.id}
                    data-testid="wa-log-row"
                    data-status={r.status}
                    data-template={r.templateKey}
                    className="border-b border-slate-100 align-top"
                  >
                    <td className="py-2 pr-3 whitespace-nowrap">{fmt(r.createdAt)}</td>
                    <td className="py-2 pr-3">
                      {templateSpec(r.templateKey)?.label ?? r.templateKey}
                    </td>
                    <td className="py-2 pr-3 whitespace-nowrap">
                      {r.kind === "staff" ? "Personal" : "Comprador"} · {logPhone(r.phone)}
                    </td>
                    <td className="py-2 pr-3">
                      <span className={`rounded px-2 py-0.5 text-xs font-medium ${s.style}`}>
                        {s.label}
                      </span>
                      {r.attempts > 1 && (
                        <span className="ml-1 text-xs text-slate-500">({r.attempts} intentos)</span>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-slate-600">{r.lastError ?? ""}</td>
                    <td className="py-2">
                      {(r.status === "failed" || r.status === "expired") && (
                        <form action={retryNotification}>
                          {pageCtx}
                          <input type="hidden" name="id" value={r.id} />
                          <button type="submit" className={secondary}>
                            Reintentar
                          </button>
                        </form>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {pages > 1 && (
          <nav className="mt-3 flex items-center gap-3 text-sm" aria-label="Páginas del registro">
            {page > 1 && (
              <Link href={`/admin/notificaciones?page=${page - 1}`} className="underline">
                Anterior
              </Link>
            )}
            <span>
              Página {page} de {pages}
            </span>
            {page < pages && (
              <Link href={`/admin/notificaciones?page=${page + 1}`} className="underline">
                Siguiente
              </Link>
            )}
          </nav>
        )}
      </section>
    </main>
  );
}
