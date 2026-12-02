"use client";

import { formatBs, formatUsd, usdToBs } from "@erp-web-bridge/shared-types";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  PANEL_LIST_SIZE,
  agentStatus,
  alertSummary,
  isOutdated,
  panelAlerts,
  type AlertLevel,
  customerAvailableUsd,
  fetchCustomers,
  fetchOrgStatus,
  canRetryOrder,
  channelLabel,
  contactSummary,
  mergeById,
  orderErrorText,
  orderStatusLabel,
  syncEntityLabel,
  toOrderRow,
  toRateEntry,
  toSyncLogRow,
  type CustomerRow,
  type OrderRow,
  type OrgStatus,
  type RateEntry,
  type SyncLogRow,
} from "../../lib/admin";
import { authorizeRealtime, createClient } from "../../lib/supabase/client";
import { ButtonLink } from "../../components/ui";
import { SignOutButton } from "../sign-out-button";
import { RateAutoPanel } from "./rate-auto-panel";
import { RateForm } from "./rate-form";
import { RetryOrderButton } from "./retry-order-button";

export interface DashboardData {
  org: OrgStatus;
  rates: RateEntry[];
  customers: { rows: CustomerRow[]; total: number };
  orders: OrderRow[];
  logs: SyncLogRow[];
}

const BADGE = {
  online: "bg-emerald-100 text-emerald-800",
  offline: "bg-red-100 text-red-800",
  never: "bg-slate-200 text-slate-700",
} as const;

const ORDER_BADGE: Record<string, string> = {
  pending_sync: "bg-amber-100 text-amber-800",
  synced_to_erp: "bg-emerald-100 text-emerald-800",
  approved: "bg-emerald-100 text-emerald-800",
  error: "bg-red-100 text-red-800",
  rejected: "bg-red-100 text-red-800",
  cancelled: "bg-slate-200 text-slate-700",
};

const ALERT_BOX: Record<AlertLevel, string> = {
  error: "border-red-300 bg-red-50 text-red-900",
  warning: "border-amber-300 bg-amber-50 text-amber-900",
  info: "border-slate-300 bg-slate-50 text-slate-800",
};

const ALERT_COUNTER: Record<AlertLevel | "none", string> = {
  error: "bg-red-600 text-white",
  warning: "bg-amber-500 text-white",
  info: "bg-slate-200 text-slate-700",
  none: "bg-emerald-100 text-emerald-800",
};

const PANEL_TITLE = "Panel · ERP Web Bridge";

/** Fecha y hora local del navegador. Se renderiza distinto en servidor y cliente: sin aviso de hidratación. */
function When({ iso }: { iso: string | null }) {
  return (
    <time dateTime={iso ?? undefined} suppressHydrationWarning>
      {iso ? new Date(iso).toLocaleString("es-VE") : "—"}
    </time>
  );
}

/** Reloj que se actualiza cada `ms`, para que "hace cuánto" y el estado del agente avancen solos. */
function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
  return now;
}

export function AdminDashboard({
  orgId,
  orgName,
  canSetRate,
  showSimulator,
  orgSwitcher,
  initial,
}: {
  orgId: string;
  orgName: string;
  canSetRate: boolean;
  showSimulator: boolean;
  /** Selector de empresa (solo se ve si el usuario pertenece a varias). */
  orgSwitcher?: ReactNode;
  initial: DashboardData;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [org, setOrg] = useState(initial.org);
  const [rates, setRates] = useState(initial.rates);
  const [customers, setCustomers] = useState(initial.customers);
  const [orders, setOrders] = useState(initial.orders);
  const [logs, setLogs] = useState(initial.logs);
  const [live, setLive] = useState(false);
  const now = useNow(15_000);

  const refreshOrg = useCallback(async () => {
    try {
      setOrg(await fetchOrgStatus(supabase, orgId));
    } catch {
      // Un fallo puntual de red no debe romper el panel: el siguiente evento o sondeo lo corrige.
    }
  }, [supabase, orgId]);

  const refreshCustomers = useCallback(async () => {
    try {
      setCustomers(await fetchCustomers(supabase, orgId));
    } catch {
      // ídem
    }
  }, [supabase, orgId]);

  // El latido del agente cambia `organizations`, que no emite eventos: se relee cada 30 s.
  useEffect(() => {
    const timer = window.setInterval(refreshOrg, 30_000);
    return () => window.clearInterval(timer);
  }, [refreshOrg]);

  // Supabase Realtime: cambios de la bitácora, los pedidos y las tasas de esta organización.
  useEffect(() => {
    const filter = `org_id=eq.${orgId}`;
    let cancelled = false;
    let channel: ReturnType<typeof supabase.channel> | null = null;
    void authorizeRealtime(supabase).then((authorized) => {
      if (cancelled || !authorized) return;
      channel = supabase
        .channel(`admin-${orgId}`)
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "sync_logs", filter },
          (payload) => {
            const row = toSyncLogRow(payload.new as Parameters<typeof toSyncLogRow>[0]);
            setLogs((list) => mergeById(list, row, PANEL_LIST_SIZE));
            void refreshOrg(); // last_sync_at cambió
            if (row.entity === "customers") void refreshCustomers();
          },
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "web_orders", filter },
          (payload) => {
            if (payload.eventType === "DELETE") return;
            const row = toOrderRow(payload.new as Parameters<typeof toOrderRow>[0]);
            setOrders((list) => mergeById(list, row, PANEL_LIST_SIZE));
          },
        )
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "exchange_rates", filter },
          (payload) => {
            const entry = toRateEntry(payload.new as Parameters<typeof toRateEntry>[0]);
            setRates((list) => mergeById(list, entry, PANEL_LIST_SIZE));
            setOrg((o) => ({ ...o, rateBs: entry.rateBs }));
            // La API anota el resultado de la revisión (estado, fuente) justo después de registrar la tasa.
            if (entry.source === "bcv") window.setTimeout(() => void refreshOrg(), 1500);
          },
        )
        .subscribe((status) => setLive(status === "SUBSCRIBED"));
    });
    return () => {
      cancelled = true;
      if (channel) void supabase.removeChannel(channel);
    };
  }, [supabase, orgId, refreshOrg, refreshCustomers]);

  const agent = agentStatus(org.lastHeartbeatAt, now);
  const alerts = panelAlerts({
    agent,
    orders,
    rateAuto: org.rateAuto,
    rateBs: org.rateBs,
    agentVersion: org.agentVersion,
    latestAgentVersion: org.latestAgentVersion,
    agentUpdateNote: org.agentUpdateNote,
  });
  const summary = alertSummary(alerts);
  const customerName = useMemo(
    () => new Map(customers.rows.map((c) => [c.id, c.name])),
    [customers.rows],
  );

  // El número de alertas también va en el título de la pestaña: se ve con el panel en segundo plano.
  useEffect(() => {
    document.title = summary.count > 0 ? `(${summary.count}) ${PANEL_TITLE}` : PANEL_TITLE;
  }, [summary.count]);

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Panel de administración</h1>
          <p className="text-sm text-slate-600">{orgName}</p>
        </div>
        <nav
          aria-label="Navegación del panel"
          className="flex flex-wrap items-center gap-2 text-sm"
        >
          {orgSwitcher}
          <a
            href="#alertas"
            data-testid="alert-counter"
            data-level={summary.level ?? "none"}
            aria-label={
              summary.count > 0 ? `${summary.label}: ver detalle` : "Sin alertas en el panel"
            }
            className={`rounded-full px-3 py-1 text-xs font-semibold ${ALERT_COUNTER[summary.level ?? "none"]}`}
          >
            {summary.label}
          </a>
          {showSimulator && (
            <ButtonLink href="/admin/simulador" size="sm">
              Simulador de ERP
            </ButtonLink>
          )}
          {canSetRate && (
            <ButtonLink href="/admin/solicitudes" size="sm">
              Solicitudes de acceso
            </ButtonLink>
          )}
          {canSetRate && (
            <ButtonLink href="/admin/precios" size="sm">
              Precios y listas
            </ButtonLink>
          )}
          {canSetRate && (
            <ButtonLink href="/admin/notificaciones" size="sm">
              Avisos por WhatsApp
            </ButtonLink>
          )}
          <ButtonLink href="/admin/pedir" size="sm">
            Pedir por un cliente
          </ButtonLink>
          {canSetRate && (
            <ButtonLink href="/admin/pedidos-publicos" size="sm">
              Pedidos públicos
            </ButtonLink>
          )}
          <ButtonLink href="/admin/conversaciones" size="sm">
            Conversaciones de WhatsApp
          </ButtonLink>
          <ButtonLink href="/catalogo" size="sm">
            Catálogo
          </ButtonLink>
          <SignOutButton />
        </nav>
      </header>

      {alerts.length > 0 && (
        <section id="alertas" aria-label="Alertas del panel" className="flex flex-col gap-3">
          {alerts.map((alert) => (
            <div
              key={alert.id}
              data-testid="panel-alert"
              data-alert-id={alert.id}
              data-level={alert.level}
              role={alert.level === "error" ? "alert" : "status"}
              className={`rounded-lg border p-4 ${ALERT_BOX[alert.level]}`}
            >
              <p className="font-semibold">{alert.title}</p>
              <p className="mt-1 text-sm">{alert.detail}</p>
              {alert.id === "agent-offline" && (
                <details className="mt-3 text-sm">
                  <summary className="cursor-pointer underline">Qué hacer</summary>
                  <ol className="mt-2 list-decimal space-y-1 pl-5">
                    <li>Revisa que el equipo del ERP esté encendido y con internet.</li>
                    <li>
                      En ese equipo, en una consola de administrador, ejecuta{" "}
                      <code className="rounded bg-white/70 px-1">erp-agent service status</code>. Si
                      está detenido, arráncalo con{" "}
                      <code className="rounded bg-white/70 px-1">erp-agent service start</code>.
                    </li>
                    <li>
                      Si no arranca, el motivo está en <code>erp-agent.log</code> (junto a la base
                      local del agente) y en el Visor de eventos de Windows.
                    </li>
                    <li>Mientras tanto, los pedidos quedan en cola y se enviarán al volver.</li>
                  </ol>
                </details>
              )}
              {(alert.id === "rate-auto-failed" || alert.id === "rate-auto-jump") && (
                <a href="#tasa" className="mt-2 inline-block text-sm underline">
                  Ir a la tasa de cambio
                </a>
              )}
              {alert.id === "orders-error" && (
                <a href="#pedidos" className="mt-2 inline-block text-sm underline">
                  Ver pedidos
                </a>
              )}
            </div>
          ))}
        </section>
      )}

      <section
        aria-label="Estado de sincronización"
        className="rounded-lg border border-slate-200 p-4"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Estado de sincronización</h2>
          <span
            data-testid="live-status"
            className={`rounded px-2 py-1 text-xs font-medium ${live ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-700"}`}
          >
            {live ? "En vivo" : "Conectando…"}
          </span>
        </div>
        <dl className="grid gap-4 sm:grid-cols-3">
          <div>
            <dt className="text-sm text-slate-600">Agente local</dt>
            <dd>
              <span
                data-testid="agent-status"
                className={`rounded px-2 py-1 text-sm font-medium ${BADGE[agent.level]}`}
              >
                {agent.text}
              </span>
              {org.agentVersion && (
                <span data-testid="agent-version" className="ml-2 text-xs text-slate-500">
                  v{org.agentVersion}
                  {isOutdated(org.agentVersion, org.latestAgentVersion) && (
                    <span data-testid="agent-outdated" className="ml-1 text-amber-700">
                      (disponible v{org.latestAgentVersion})
                    </span>
                  )}
                </span>
              )}
              {org.agentUpdateNote && (
                <p data-testid="agent-update-note" className="mt-1 text-xs text-slate-600">
                  {org.agentUpdateNote}
                </p>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-slate-600">Última sincronización</dt>
            <dd data-testid="last-sync">
              <When iso={org.lastSyncAt} />
            </dd>
          </div>
          <div>
            <dt className="text-sm text-slate-600">Pedidos por enviar al ERP</dt>
            <dd data-testid="pending-orders">
              {orders.filter((o) => o.status === "pending_sync").length}
            </dd>
          </div>
        </dl>
      </section>

      <section
        id="tasa"
        aria-label="Tasa de cambio"
        className="rounded-lg border border-slate-200 p-4"
      >
        <h2 className="mb-3 text-lg font-semibold">Tasa de cambio</h2>
        <p className="mb-3">
          Vigente: <strong data-testid="current-rate">{formatBs(org.rateBs)}</strong> por USD
        </p>
        {canSetRate ? (
          <RateForm currentRate={org.rateBs} />
        ) : (
          <p className="text-sm text-slate-600">Solo un administrador puede cambiar la tasa.</p>
        )}
        <RateAutoPanel auto={org.rateAuto} canEdit={canSetRate} onChanged={refreshOrg} />
        <details className="mt-4">
          <summary className="cursor-pointer text-sm underline">Historial reciente</summary>
          <ul className="mt-2 text-sm" data-testid="rate-history">
            {rates.slice(0, 10).map((r) => (
              <li key={r.id} className="flex gap-3">
                <span>{formatBs(r.rateBs)}</span>
                <span className="text-slate-600">{r.source}</span>
                <When iso={r.createdAt} />
              </li>
            ))}
          </ul>
        </details>
      </section>

      <section id="pedidos" aria-label="Pedidos">
        <h2 className="mb-3 text-lg font-semibold">Pedidos</h2>
        {orders.length === 0 ? (
          <p className="text-slate-600">Aún no hay pedidos.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" data-testid="orders-table">
              <thead>
                <tr className="border-b border-slate-300">
                  <th className="py-2">Pedido</th>
                  <th>Cliente</th>
                  <th>Total</th>
                  <th>Estado</th>
                  <th>Fecha</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id} className="border-b border-slate-200" data-order-id={o.id}>
                    <td className="py-2 font-mono text-xs">{o.id.slice(0, 8)}</td>
                    <td>
                      {customerName.get(o.customerId) ?? "—"}
                      {o.channel !== "web" && (
                        <p className="mt-1 text-xs text-slate-700" data-testid="order-channel">
                          {channelLabel(o.channel)}
                        </p>
                      )}
                      {contactSummary(o) && (
                        <p className="text-xs text-slate-700" data-testid="order-contact">
                          {contactSummary(o)}
                        </p>
                      )}
                    </td>
                    <td>
                      {formatUsd(o.totalUsd)}
                      <br />
                      <span className="text-xs text-slate-600">
                        {formatBs(usdToBs(o.totalUsd, o.rateUsed))}
                      </span>
                    </td>
                    <td>
                      <span
                        data-testid="order-status"
                        className={`rounded px-2 py-0.5 text-xs font-medium ${ORDER_BADGE[o.status] ?? "bg-slate-200"}`}
                      >
                        {orderStatusLabel(o.status)}
                      </span>
                      {o.erpReference && (
                        <span data-testid="order-ref" className="ml-1 text-xs text-slate-600">
                          {o.erpReference}
                        </span>
                      )}
                      {orderErrorText(o.status, o.errorDetail) && (
                        <p data-testid="order-error" className="mt-1 text-xs text-red-700">
                          <strong>Motivo:</strong> {orderErrorText(o.status, o.errorDetail)}
                        </p>
                      )}
                      {canRetryOrder(o.status) && <RetryOrderButton orderId={o.id} />}
                    </td>
                    <td>
                      <When iso={o.createdAt} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-label="Clientes">
        <h2 className="mb-1 text-lg font-semibold">Clientes</h2>
        <p className="mb-3 text-sm text-slate-600" data-testid="customers-count">
          {customers.rows.length === customers.total
            ? `${customers.total} clientes`
            : `Mostrando ${customers.rows.length} de ${customers.total} clientes`}
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm" data-testid="customers-table">
            <thead>
              <tr className="border-b border-slate-300">
                <th className="py-2">Código</th>
                <th>Cliente</th>
                <th>RIF</th>
                <th className="text-right">Límite</th>
                <th className="text-right">Deuda</th>
                <th className="text-right">Disponible</th>
              </tr>
            </thead>
            <tbody>
              {customers.rows.map((c) => (
                <tr key={c.id} className="border-b border-slate-200">
                  <td className="py-2 font-mono text-xs">{c.code}</td>
                  <td>
                    {c.name}
                    {!c.isActive && <span className="ml-1 text-xs text-slate-500">(inactivo)</span>}
                  </td>
                  <td>{c.taxId}</td>
                  <td className="text-right">{formatUsd(c.creditLimitUsd)}</td>
                  <td className="text-right">{formatUsd(c.debtUsd)}</td>
                  <td className="text-right">
                    {formatUsd(customerAvailableUsd(c.creditLimitUsd, c.debtUsd))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-label="Bitácora de sincronización">
        <h2 className="mb-3 text-lg font-semibold">Bitácora de sincronización</h2>
        {logs.length === 0 ? (
          <p className="text-slate-600">Todavía no hay sincronizaciones.</p>
        ) : (
          <ul className="text-sm" data-testid="sync-log">
            {logs.map((l) => (
              <li key={l.id} className="flex flex-wrap gap-x-3 border-b border-slate-200 py-2">
                <When iso={l.createdAt} />
                <span className="font-medium">{syncEntityLabel(l.entity)}</span>
                <span>{l.records} registros</span>
                <span className={l.status === "error" ? "text-red-700" : "text-emerald-800"}>
                  {l.status === "success"
                    ? "Correcta"
                    : l.status === "partial"
                      ? "Parcial"
                      : "Con error"}
                </span>
                {l.errorDetail && <span className="text-red-700">{l.errorDetail}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
