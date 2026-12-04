import { formatBs, formatUsd } from "@erp-web-bridge/shared-types";
import { redirect } from "next/navigation";
import { ButtonLink } from "../../components/ui";
import { fetchMembershipChoice } from "../../lib/catalog";
import {
  fetchMyOrders,
  formatOrderDate,
  parseOrdersPage,
  type OrderTone,
} from "../../lib/orders-history";
import { createClient } from "../../lib/supabase/server";
import { BuyerHeader } from "../buyer-header";

export const metadata = { title: "Mis pedidos · ERP Web Bridge" };

const TONE_STYLES: Record<OrderTone, string> = {
  info: "bg-info-50 text-info-900",
  success: "bg-brand-100 text-brand-800",
  warning: "bg-warn-50 text-warn-900",
  error: "bg-danger-50 text-danger-800",
  neutral: "bg-slate-100 text-slate-700",
};

export default async function MyOrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const page = parseOrdersPage((await searchParams).page);
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { current: membership, all } = await fetchMembershipChoice(supabase, user.id);
  if (!membership) redirect("/acceso");
  // El personal ve los pedidos en el panel; esta pantalla es del comprador.
  if (membership.role !== "customer") redirect("/admin");

  const history = await fetchMyOrders(supabase, membership, page);

  return (
    <>
      <BuyerHeader
        userId={user.id}
        membership={membership}
        memberships={all}
        returnTo="/pedidos"
        nameAs="p"
      />
      <main className="mx-auto max-w-3xl px-3 py-5 sm:px-8">
        <div className="mb-5">
          <h1 className="text-2xl font-bold">Mis pedidos</h1>
          <p className="text-sm text-ink-muted">{membership.orgName}</p>
        </div>

        {history.orders.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-slate-600">
            {history.total > 0 ? "No hay pedidos en esta página." : "Todavía no has hecho pedidos."}{" "}
            <a href="/catalogo" className="underline">
              Ver el catálogo
            </a>
          </p>
        ) : (
          <ul className="flex flex-col gap-4" aria-label="Historial de pedidos">
            {history.orders.map((order) => (
              <li
                key={order.id}
                aria-label={`Pedido ${order.reference}`}
                data-testid="my-order"
                className="rounded-2xl bg-white p-4 shadow-(--shadow-card) ring-1 ring-slate-200"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-semibold">
                      Pedido <span data-testid="my-order-ref">{order.reference}</span>
                    </p>
                    <p className="text-xs text-slate-500">{formatOrderDate(order.createdAt)}</p>
                  </div>
                  <span
                    data-testid="my-order-status"
                    data-tone={order.status.tone}
                    className={`rounded px-2 py-1 text-xs font-medium ${TONE_STYLES[order.status.tone]}`}
                  >
                    {order.status.label}
                  </span>
                </div>
                {order.status.hint && (
                  <p className="mt-2 text-sm text-slate-700">{order.status.hint}</p>
                )}
                <p className="mt-2 text-sm">
                  Total:{" "}
                  <strong data-testid="my-order-total-usd">{formatUsd(order.totalUsd)}</strong>{" "}
                  <span className="text-slate-600" data-testid="my-order-total-bs">
                    ({formatBs(order.totalBs)})
                  </span>
                </p>
                <details className="mt-2 text-sm">
                  <summary className="cursor-pointer underline">
                    {order.lines.length === 1
                      ? "Ver el producto"
                      : `Ver los ${order.lines.length} productos`}
                  </summary>
                  <table className="mt-2 w-full text-left text-xs">
                    <caption className="sr-only">Productos del pedido {order.reference}</caption>
                    <thead>
                      <tr className="border-b border-slate-200">
                        <th scope="col" className="py-1">
                          Producto
                        </th>
                        <th scope="col">Cant.</th>
                        <th scope="col">Precio</th>
                        <th scope="col" className="text-right">
                          Subtotal
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {order.lines.map((line) => (
                        <tr key={line.sku} className="border-b border-slate-100">
                          <td className="py-1">
                            {line.name} <span className="text-slate-500">({line.sku})</span>
                          </td>
                          <td>{String(line.quantity).replace(".", ",")}</td>
                          <td>{formatUsd(line.unitUsd)}</td>
                          <td className="text-right">{formatUsd(line.lineUsd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              </li>
            ))}
          </ul>
        )}

        {history.pageCount > 1 && (
          <nav
            aria-label="Páginas de pedidos"
            className="mt-6 flex items-center justify-between text-sm"
          >
            {history.page > 1 ? (
              <ButtonLink
                href={`/pedidos?page=${history.page - 1}`}
                variant="secondary"
                size="sm"
                rel="prev"
              >
                Más recientes
              </ButtonLink>
            ) : (
              <span />
            )}
            <span aria-current="page">
              Página {history.page} de {history.pageCount}
            </span>
            {history.page < history.pageCount ? (
              <ButtonLink
                href={`/pedidos?page=${history.page + 1}`}
                variant="secondary"
                size="sm"
                rel="next"
              >
                Más antiguos
              </ButtonLink>
            ) : (
              <span />
            )}
          </nav>
        )}
      </main>
    </>
  );
}
