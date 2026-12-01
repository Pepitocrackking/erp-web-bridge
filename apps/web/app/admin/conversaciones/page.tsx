import Link from "next/link";
import { redirect } from "next/navigation";
import { apiUrl } from "../../../lib/api-url";
import { fetchMembership } from "../../../lib/catalog";
import {
  HANDOFF_LABEL,
  DELIVERY_LABEL,
  STATUS_LABEL,
  contactKindLabel,
  contactLabel,
  fetchConversations,
  fetchThread,
  parsePhoneParam,
  phoneToDigits,
} from "../../../lib/conversations";
import { createClient } from "../../../lib/supabase/server";
import { Alert, Button } from "../../../components/ui";
import { SignOutButton } from "../../sign-out-button";
import { AutoRefresh } from "../notificaciones/auto-refresh";
import { releaseControl, sendStaffMessage, takeControl } from "./actions";

export const metadata = { title: "Conversaciones de WhatsApp · ERP Web Bridge" };

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const fmt = (iso: string) =>
  new Date(iso).toLocaleString("es-VE", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone: "America/Caracas",
  });

export default async function ConversationsPage({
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
  if (membership.role === "customer") redirect("/catalogo");

  const params = await searchParams;
  const ok = one(params.ok);
  const error = one(params.error);
  const selected = parsePhoneParam(one(params.phone));
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) redirect("/login");

  const [list, thread] = await Promise.all([
    fetchConversations(apiUrl(), membership.orgId, session.access_token),
    selected ? fetchThread(apiUrl(), membership.orgId, selected, session.access_token) : null,
  ]);
  const human = thread?.conversation.mode === "human";

  return (
    <main className="mx-auto max-w-6xl p-4 sm:p-8">
      <AutoRefresh seconds={6} />
      <header className="mb-6 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Conversaciones de WhatsApp</h1>
          <p className="text-sm text-slate-600">{membership.orgName}</p>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <Link href="/admin" className="underline">
            Panel
          </Link>
          <Link href="/catalogo" className="underline">
            Ir al catálogo
          </Link>
          <SignOutButton />
        </div>
      </header>

      {ok && (
        <Alert tone="success" className="mb-4">
          {ok}
        </Alert>
      )}
      {error && (
        <Alert tone="error" className="mb-4">
          {error}
        </Alert>
      )}
      {list === null && (
        <Alert tone="error" className="mb-4">
          No se pudieron cargar las conversaciones. Inténtalo de nuevo en unos segundos.
        </Alert>
      )}

      <div className="grid gap-6 md:grid-cols-[20rem_1fr]">
        <section aria-labelledby="lista">
          <h2 id="lista" className="mb-2 text-lg font-semibold">
            Conversaciones
          </h2>
          {list && list.items.length === 0 && (
            <p data-testid="conv-empty" className="text-sm text-slate-600">
              Todavía nadie ha escrito al bot.
            </p>
          )}
          <ul className="flex flex-col gap-2" data-testid="conv-list">
            {list?.items.map((c) => {
              const digits = phoneToDigits(c.phone);
              return (
                <li key={c.phone}>
                  <Link
                    href={`/admin/conversaciones?phone=${digits}`}
                    data-testid="conv-item"
                    data-phone={c.phone}
                    data-mode={c.mode}
                    aria-current={selected === digits ? "true" : undefined}
                    className={`block rounded border p-3 text-sm hover:bg-slate-50 ${selected === digits ? "border-slate-900 bg-slate-50" : "border-slate-300"}`}
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="font-medium">{contactLabel(c)}</span>
                      {c.mode === "human" && (
                        <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">
                          Atiende una persona
                        </span>
                      )}
                    </span>
                    <span className="block text-xs text-slate-600">
                      {contactKindLabel(c.contactKind)} · {c.phone}
                    </span>
                    {c.preview && (
                      <span className="mt-1 block truncate text-slate-700">{c.preview}</span>
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>

        <section aria-labelledby="hilo">
          <h2 id="hilo" className="mb-2 text-lg font-semibold">
            {thread ? contactLabel(thread.conversation) : "Conversación"}
          </h2>
          {!selected && (
            <p className="text-sm text-slate-600">Elige una conversación de la lista.</p>
          )}
          {selected && !thread && (
            <p className="text-sm text-slate-600">No se encontró esa conversación.</p>
          )}
          {thread && (
            <div data-testid="conv-thread" data-mode={thread.conversation.mode}>
              <p className="mb-3 text-sm text-slate-600">
                {contactKindLabel(thread.conversation.contactKind)} · {thread.conversation.phone}
                {thread.conversation.handoffReason &&
                  human &&
                  ` · ${HANDOFF_LABEL[thread.conversation.handoffReason] ?? ""}`}
              </p>

              <div className="mb-4 flex flex-wrap items-center gap-3">
                {human ? (
                  <form action={releaseControl}>
                    <input
                      type="hidden"
                      name="phone"
                      value={phoneToDigits(thread.conversation.phone)}
                    />
                    <Button type="submit" variant="secondary" size="sm" data-testid="conv-release">
                      Devolver al bot
                    </Button>
                  </form>
                ) : (
                  <form action={takeControl}>
                    <input
                      type="hidden"
                      name="phone"
                      value={phoneToDigits(thread.conversation.phone)}
                    />
                    <Button type="submit" size="sm" data-testid="conv-take">
                      Tomar el control
                    </Button>
                  </form>
                )}
                <span className="text-sm text-slate-600">
                  {thread.conversation.windowOpen
                    ? "Puedes escribirle con texto libre (menos de 24 h desde su último mensaje)."
                    : "Pasaron más de 24 h desde su último mensaje: solo se puede enviar una plantilla para reabrir."}
                </span>
              </div>

              <ol
                className="mb-4 flex max-h-[28rem] flex-col gap-2 overflow-y-auto rounded border border-slate-200 p-3"
                data-testid="conv-messages"
              >
                {thread.messages.length === 0 && (
                  <li className="text-sm text-slate-600">Sin mensajes.</li>
                )}
                {thread.messages.map((m) => (
                  <li
                    key={m.id}
                    data-testid="conv-message"
                    data-author={m.author}
                    className={`max-w-[85%] whitespace-pre-wrap rounded p-2 text-sm ${
                      m.author === "customer"
                        ? "self-start bg-slate-100"
                        : m.author === "staff"
                          ? "self-end bg-emerald-100"
                          : "self-end bg-sky-100"
                    }`}
                  >
                    <span className="block">{m.text}</span>
                    <span className="mt-1 block text-xs text-slate-600">
                      {m.author === "customer"
                        ? "Cliente"
                        : m.author === "staff"
                          ? "Tienda"
                          : "Bot"}{" "}
                      · {fmt(m.at)}
                      {m.status &&
                        m.status !== "sent" &&
                        ` · ${STATUS_LABEL[m.status] ?? m.status}`}
                      {m.delivery && (
                        <span data-testid="conv-delivery" data-delivery={m.delivery}>
                          {" · "}
                          {DELIVERY_LABEL[m.delivery]}
                          {m.deliveryError && ` (${m.deliveryError})`}
                        </span>
                      )}
                      {m.viaTemplate && " · se envió la plantilla de reapertura"}
                      {m.error && m.status === "failed" && ` · ${m.error}`}
                    </span>
                  </li>
                ))}
              </ol>

              {human && (
                <form action={sendStaffMessage} className="flex flex-col gap-2">
                  <input
                    type="hidden"
                    name="phone"
                    value={phoneToDigits(thread.conversation.phone)}
                  />
                  <label className="flex flex-col gap-1 text-sm font-medium">
                    Tu mensaje
                    <textarea
                      name="text"
                      required
                      maxLength={1000}
                      rows={3}
                      data-testid="conv-text"
                      className="rounded border border-slate-300 px-2 py-1.5 font-normal"
                    />
                  </label>
                  <div>
                    <Button type="submit" data-testid="conv-send">
                      Enviar
                    </Button>
                  </div>
                </form>
              )}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
