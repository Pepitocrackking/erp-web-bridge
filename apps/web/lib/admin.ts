import {
  EXCHANGE_RATE_MAX,
  compareVersions,
  formatBs,
  maskDocument,
} from "@erp-web-bridge/shared-types";
import type { SupabaseClient } from "@supabase/supabase-js";

/** Un agente que no ha dado señales en este tiempo se considera sin conexión (el latido es cada minuto). */
export const AGENT_ONLINE_WINDOW_MS = 3 * 60_000;

export interface AgentStatus {
  level: "online" | "offline" | "never";
  text: string;
}

export function agentStatus(lastHeartbeatAt: string | null, nowMs: number): AgentStatus {
  const seen = lastHeartbeatAt ? Date.parse(lastHeartbeatAt) : Number.NaN;
  if (Number.isNaN(seen)) return { level: "never", text: "Nunca se ha conectado" };
  const age = nowMs - seen;
  if (age < AGENT_ONLINE_WINDOW_MS) return { level: "online", text: "Conectado" };
  const minutes = Math.floor(age / 60_000);
  if (minutes < 60) return { level: "offline", text: `Sin conexión desde hace ${minutes} min` };
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return { level: "offline", text: `Sin conexión desde hace ${hours} h` };
  return { level: "offline", text: `Sin conexión desde hace ${Math.floor(hours / 24)} d` };
}

export type AlertLevel = "error" | "warning" | "info";

/** Tasa automática (BCV) de la organización: configuración y resultado de la última revisión. */
export interface RateAutoState {
  enabled: boolean;
  intervalMinutes: number;
  respectManual: boolean;
  checkedAt: string | null;
  okAt: string | null;
  status: "ok" | "unchanged" | "manual_priority" | "source_failed" | "jump_rejected" | null;
  detail: string | null;
  provider: string | null;
}

/** Intervalos que ofrece el panel (la API admite cualquier valor de 15 a 1440 minutos). */
export const RATE_AUTO_INTERVALS: readonly number[] = [15, 30, 60, 180, 360, 720, 1440];

export function intervalLabel(minutes: number): string {
  if (minutes < 60) return `${minutes} minutos`;
  if (minutes === 60) return "1 hora";
  if (minutes < 1440) return `${minutes / 60} horas`;
  return "24 horas";
}

const RATE_AUTO_STATUS_TEXT: Record<NonNullable<RateAutoState["status"]>, string> = {
  ok: "Tasa actualizada",
  unchanged: "Sin cambios",
  manual_priority: "Se respetó la tasa manual de hoy",
  source_failed: "No respondió ninguna fuente",
  jump_rejected: "Lectura descartada por variar demasiado",
};

/** Texto del resultado de la última revisión para la sección de la tasa. */
export function rateAutoStatusText(state: RateAutoState): string {
  if (!state.enabled) return "Desactivada";
  if (!state.status) return "Pendiente de la primera revisión";
  const via =
    state.provider && (state.status === "ok" || state.status === "unchanged")
      ? ` (${state.provider})`
      : "";
  return `${RATE_AUTO_STATUS_TEXT[state.status]}${via}`;
}

export interface PanelAlert {
  id:
    | "agent-offline"
    | "agent-never"
    | "agent-outdated"
    | "agent-update-problem"
    | "orders-error"
    | "rate-auto-failed"
    | "rate-auto-jump";
  level: AlertLevel;
  title: string;
  detail: string;
}

/** Notas del agente que son un problema (no el aviso normal de «Actualizada de X a Y»). */
const UPDATE_PROBLEM = /rechazada|revertida|no se pudo/i;

/** El agente está desactualizado si se conoce su versión, hay una publicada y es mayor. */
export function isOutdated(agentVersion?: string | null, latest?: string | null): boolean {
  if (!agentVersion || !latest) return false;
  try {
    return compareVersions(latest, agentVersion) > 0;
  } catch {
    return false; // una versión que no es semver (p. ej. «dev») no se compara
  }
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Lo que el personal debe ver al abrir el panel, de lo más grave a lo menos. Sale del mismo estado
 * que el resto del panel (latido del agente y pedidos), así que se actualiza en vivo.
 */
export function panelAlerts(input: {
  agent: AgentStatus;
  orders: readonly { status: string }[];
  rateAuto?: RateAutoState | null;
  rateBs?: number;
  /** Versión que informa el agente, la más reciente publicada y el estado de su actualización. */
  agentVersion?: string | null;
  latestAgentVersion?: string | null;
  agentUpdateNote?: string | null;
}): PanelAlert[] {
  const alerts: PanelAlert[] = [];
  const waiting = input.orders.filter((o) => o.status === "pending_sync").length;
  const failed = input.orders.filter((o) => o.status === "error").length;

  if (input.agent.level === "offline") {
    const waitingText =
      waiting > 0
        ? ` ${waiting === 1 ? "1 pedido espera al agente" : `${waiting} pedidos esperan al agente`} para llegar al ERP.`
        : "";
    alerts.push({
      id: "agent-offline",
      level: "error",
      title: "El agente local no responde",
      detail: `${input.agent.text}. El catálogo muestra el último estado válido: precios y existencias pueden estar desactualizados.${waitingText}`,
    });
  } else if (input.agent.level === "never") {
    alerts.push({
      id: "agent-never",
      level: "info",
      title: "Aún no hay un agente conectado",
      detail:
        "Instala el agente en el equipo del ERP (erp-agent service install) con la clave de esta organización para empezar a sincronizar.",
    });
  }
  if (isOutdated(input.agentVersion, input.latestAgentVersion)) {
    alerts.push({
      id: "agent-outdated",
      level: "warning",
      title: "El agente local está desactualizado",
      detail: `Corre la versión ${input.agentVersion} y ya está publicada la ${input.latestAgentVersion}. Con la actualización automática activada (update.enabled en agent.yaml) se instalará sola; si no, reemplaza erp-agent.exe por la versión nueva.`,
    });
  }
  if (input.agentUpdateNote && UPDATE_PROBLEM.test(input.agentUpdateNote)) {
    alerts.push({
      id: "agent-update-problem",
      level: "warning",
      title: "Problema con la actualización del agente",
      detail: input.agentUpdateNote,
    });
  }
  if (failed > 0) {
    alerts.push({
      id: "orders-error",
      level: "warning",
      title: `${plural(failed, "pedido", "pedidos")} con error`,
      detail: "El ERP no los aceptó. Revisa el motivo en la lista de pedidos y usa «Reintentar».",
    });
  }
  const auto = input.rateAuto;
  if (auto?.enabled && auto.status === "source_failed") {
    const current = input.rateBs === undefined ? "" : ` (${formatBs(input.rateBs)} por USD)`;
    alerts.push({
      id: "rate-auto-failed",
      level: "warning",
      title: "No se pudo actualizar la tasa del BCV",
      detail: `Ninguna fuente respondió, así que se conserva la última tasa${current}. Se reintentará sola; si la necesitas ya, fíjala a mano.`,
    });
  } else if (auto?.enabled && auto.status === "jump_rejected") {
    alerts.push({
      id: "rate-auto-jump",
      level: "warning",
      title: "La tasa del BCV cambió demasiado y no se aplicó",
      detail: `${auto.detail ?? "La lectura varía mucho frente a la tasa vigente."} Si es correcta, usa «Actualizar ahora» y acepta el cambio; si no, fíjala a mano.`,
    });
  }
  return alerts;
}

/** Resumen para la cabecera: cuántas alertas piden atención (la informativa no cuenta) y su gravedad. */
export function alertSummary(alerts: readonly PanelAlert[]): {
  count: number;
  level: AlertLevel | null;
  label: string;
} {
  const count = alerts.filter((a) => a.level !== "info").length;
  const level = alerts.some((a) => a.level === "error")
    ? "error"
    : alerts.some((a) => a.level === "warning")
      ? "warning"
      : alerts.length > 0
        ? "info"
        : null;
  return { count, level, label: count === 0 ? "Sin alertas" : plural(count, "alerta", "alertas") };
}

/** Pone `row` al principio (lo más nuevo primero) o la reemplaza en su sitio si ya estaba; recorta a `max`. */
export function mergeById<T extends { id: string }>(list: T[], row: T, max: number): T[] {
  const index = list.findIndex((item) => item.id === row.id);
  if (index >= 0) return list.map((item, i) => (i === index ? row : item));
  return [row, ...list].slice(0, max);
}

const ORDER_LABELS: Record<string, string> = {
  pending_sync: "Pendiente de enviar al ERP",
  synced_to_erp: "Enviado al ERP",
  approved: "Aprobado",
  rejected: "Rechazado",
  cancelled: "Anulado",
  error: "Error",
};
export const orderStatusLabel = (status: string) => ORDER_LABELS[status] ?? status;

/** Un id de pedido es un UUID; la acción de reintento lo comprueba antes de armar la URL de la API. */
export const isOrderId = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

/** Solo un pedido en error se puede reintentar desde el panel. */
export const canRetryOrder = (status: string) => status === "error";

/**
 * Motivo del error de un pedido tal como lo ve el personal. Un pedido en error siempre muestra
 * algo (aunque el agente no mandara detalle); en otros estados solo si hay un motivo guardado.
 */
export function orderErrorText(status: string, detail: string | null): string | null {
  const text = detail?.trim();
  if (text) return text;
  return status === "error" ? "El ERP no aceptó el pedido (sin más detalle)." : null;
}

/** Traduce la respuesta de POST /v1/orgs/:orgId/orders/:orderId/retry a un mensaje para el personal. */
export function retryOutcome(
  status: number,
  body: { status?: string; changed?: boolean } | null,
): { error: string | null; info?: string } {
  if (status === 200) {
    return body?.changed === false
      ? { error: null, info: "El pedido ya estaba pendiente de enviar al ERP." }
      : {
          error: null,
          info: "El pedido volvió a la cola: el agente lo enviará al ERP en su próximo ciclo.",
        };
  }
  if (status === 403) return { error: "Solo el personal de la empresa puede reintentar pedidos." };
  if (status === 404) return { error: "No se encontró el pedido." };
  if (status === 409) {
    const now = body?.status ? orderStatusLabel(body.status) : "otro estado";
    return { error: `El pedido ya no está en error (ahora: ${now}), no se puede reintentar.` };
  }
  if (status === 429) return { error: "Demasiados intentos seguidos. Espera un minuto." };
  return { error: "No se pudo reintentar el pedido. Inténtalo de nuevo." };
}

/** Lee el formulario de la tasa automática; null si algo no es válido. */
export function parseRateAutoForm(form: {
  get(name: string): FormDataEntryValue | null;
}): { enabled: boolean; interval_minutes: number; respect_manual: boolean } | null {
  const interval = Number(form.get("interval"));
  if (!Number.isInteger(interval) || interval < 15 || interval > 1440) return null;
  return {
    enabled: form.get("enabled") === "on",
    interval_minutes: interval,
    respect_manual: form.get("respectManual") === "on",
  };
}

/** Traduce la respuesta de PUT .../exchange-rate/auto a un mensaje para el administrador. */
export function saveRateAutoOutcome(
  status: number,
  enabled: boolean,
): { error: string | null; info?: string } {
  if (status === 200) {
    return {
      error: null,
      info: enabled ? "Tasa automática activada." : "Tasa automática desactivada.",
    };
  }
  if (status === 403)
    return { error: "Solo un administrador puede configurar la tasa automática." };
  if (status === 429) return { error: "Demasiados cambios seguidos. Espera un minuto." };
  return { error: "No se pudo guardar la configuración. Inténtalo de nuevo." };
}

/** Traduce la respuesta de POST .../exchange-rate/auto/refresh («Actualizar ahora»). */
export function refreshRateAutoOutcome(
  status: number,
  body: { status?: string | null; detail?: string | null; provider?: string | null } | null,
): { error: string | null; info?: string } {
  if (status === 403) return { error: "Solo un administrador puede actualizar la tasa." };
  if (status === 429) return { error: "Demasiados intentos seguidos. Espera un minuto." };
  if (status !== 201 && status !== 200) {
    return { error: "No se pudo actualizar la tasa. Inténtalo de nuevo." };
  }
  switch (body?.status) {
    case "ok":
      return { error: null, info: `Tasa actualizada desde ${body.provider ?? "el BCV"}.` };
    case "unchanged":
      return { error: null, info: "La tasa del BCV es la misma que la vigente." };
    case "manual_priority":
      return { error: null, info: body.detail ?? "Hay una tasa manual de hoy; no se aplicó." };
    case "jump_rejected":
      return {
        error: `${body.detail ?? "La lectura varía demasiado."} Marca «Aceptar aunque cambie mucho» para aplicarla.`,
      };
    case "source_failed":
      return { error: "No respondió ninguna fuente. Se conserva la última tasa." };
    default:
      return { error: "Respuesta inesperada del servidor." };
  }
}

const ENTITY_LABELS: Record<string, string> = {
  products: "Productos",
  customers: "Clientes",
  orders: "Pedidos",
  heartbeat: "Latido del agente",
};
export const syncEntityLabel = (entity: string) => ENTITY_LABELS[entity] ?? entity;

/** Crédito libre de un cliente según el ERP (límite - deuda), en centavos para no arrastrar decimales. */
export function customerAvailableUsd(limitUsd: number, debtUsd: number): number {
  return Math.max(Math.round(limitUsd * 100) - Math.round(debtUsd * 100), 0) / 100;
}

/** Tasa escrita por el administrador: acepta coma o punto, hasta 4 decimales; null si no es válida. */
export function parseRateInput(text: string): number | null {
  const cleaned = text.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,4})?$/.test(cleaned)) return null;
  const value = Number(cleaned);
  return value > 0 && value <= EXCHANGE_RATE_MAX ? value : null;
}

// ---------------------------------------------------------------------------
// Lecturas con el JWT del usuario (RLS decide qué ve). Sirven en el servidor y en el navegador.
// ---------------------------------------------------------------------------

export interface OrgStatus {
  name: string;
  rateBs: number;
  rateAuto: RateAutoState;
  lastSyncAt: string | null;
  lastHeartbeatAt: string | null;
  agentVersion: string | null;
  /** Estado de la actualización automática que informa el agente (null si no hay nada). */
  agentUpdateNote: string | null;
  /** Última versión del agente publicada para Windows (null si no hay releases). */
  latestAgentVersion: string | null;
}

export interface RateEntry {
  id: string;
  rateBs: number;
  source: string;
  createdAt: string;
}

export interface CustomerRow {
  id: string;
  code: string;
  name: string;
  taxId: string;
  creditLimitUsd: number;
  debtUsd: number;
  isActive: boolean;
}

export interface OrderRow {
  id: string;
  customerId: string;
  status: string;
  totalUsd: number;
  rateUsed: number;
  erpReference: string | null;
  errorDetail: string | null;
  createdAt: string;
  /** Por dónde entró: web (comprador), whatsapp, web_public (sin cuenta) o staff (lo tomó el vendedor). */
  channel: string;
  /** Quién pidió, cuando el cliente del ERP es genérico (pedido público o de WhatsApp). */
  contactName: string | null;
  contactPhone: string | null;
  /** Cédula o RIF ya enmascarada (`V-••••5678`): la lista nunca muestra el documento entero. */
  contactDocument: string | null;
}

export interface SyncLogRow {
  id: string;
  entity: string;
  direction: string;
  records: number;
  status: string;
  errorDetail: string | null;
  createdAt: string;
}

export const PANEL_LIST_SIZE = 50;

function must<T>(
  result: { data: T | null; error: { message: string } | null },
  what: string,
): NonNullable<T> {
  if (result.error) throw new Error(`No se pudo leer ${what}: ${result.error.message}`);
  if (result.data === null || result.data === undefined) {
    throw new Error(`No se encontró ${what}`);
  }
  return result.data as NonNullable<T>;
}

// Una sola cadena literal: el cliente de Supabase deduce los tipos de las columnas de ella.
const ORG_STATUS_COLUMNS =
  "name, exchange_rate_bs, last_sync_at, last_heartbeat_at, agent_version, agent_update_note, rate_auto_enabled, rate_auto_interval_minutes, rate_auto_respect_manual, rate_auto_checked_at, rate_auto_ok_at, rate_auto_status, rate_auto_detail, rate_auto_provider" as const;

/** Plataforma del agente que muestra el panel (el servicio de Windows). */
const PANEL_AGENT_PLATFORM = "windows-amd64";

/** La versión más alta (semver) entre las releases activas; null si no hay ninguna. */
export async function fetchLatestAgentVersion(supabase: SupabaseClient): Promise<string | null> {
  const { data, error } = await supabase
    .from("agent_releases")
    .select("version")
    .eq("platform", PANEL_AGENT_PLATFORM)
    .eq("is_active", true);
  // Un fallo aquí no debe tirar el panel entero: sin dato, simplemente no se avisa.
  if (error || !data) return null;
  let best: string | null = null;
  for (const row of data) {
    const v = String(row.version);
    try {
      if (best === null || compareVersions(v, best) > 0) best = v;
    } catch {
      // versión no válida: se ignora
    }
  }
  return best;
}

export async function fetchOrgStatus(supabase: SupabaseClient, orgId: string): Promise<OrgStatus> {
  const [{ data: o, error }, latestAgentVersion] = await Promise.all([
    supabase.from("organizations").select(ORG_STATUS_COLUMNS).eq("id", orgId).single(),
    fetchLatestAgentVersion(supabase),
  ]);
  if (error) throw new Error(`No se pudo leer la organización: ${error.message}`);
  return {
    name: o.name,
    rateBs: Number(o.exchange_rate_bs),
    rateAuto: {
      enabled: o.rate_auto_enabled,
      intervalMinutes: o.rate_auto_interval_minutes,
      respectManual: o.rate_auto_respect_manual,
      checkedAt: o.rate_auto_checked_at,
      okAt: o.rate_auto_ok_at,
      status: o.rate_auto_status,
      detail: o.rate_auto_detail,
      provider: o.rate_auto_provider,
    },
    lastSyncAt: o.last_sync_at,
    lastHeartbeatAt: o.last_heartbeat_at,
    agentVersion: o.agent_version,
    agentUpdateNote: o.agent_update_note,
    latestAgentVersion,
  };
}

interface RateDbRow {
  id: string;
  rate_bs: number | string;
  source: string;
  created_at: string;
}
export const toRateEntry = (r: RateDbRow): RateEntry => ({
  id: r.id,
  rateBs: Number(r.rate_bs),
  source: r.source,
  createdAt: r.created_at,
});

export async function fetchRates(supabase: SupabaseClient, orgId: string): Promise<RateEntry[]> {
  const rows = must(
    await supabase
      .from("exchange_rates")
      .select("id, rate_bs, source, created_at")
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
      .limit(PANEL_LIST_SIZE),
    "las tasas",
  );
  return (rows as RateDbRow[]).map(toRateEntry);
}

export async function fetchCustomers(
  supabase: SupabaseClient,
  orgId: string,
): Promise<{ rows: CustomerRow[]; total: number }> {
  const result = await supabase
    .from("b2b_customers")
    .select(
      "id, erp_customer_code, business_name, tax_id, credit_limit_usd, current_debt_usd, is_active",
      {
        count: "exact",
      },
    )
    .eq("org_id", orgId)
    .order("business_name", { ascending: true })
    .limit(200);
  const data = must(result, "los clientes");
  return {
    total: result.count ?? data.length,
    rows: data.map((c) => ({
      id: c.id,
      code: c.erp_customer_code,
      name: c.business_name,
      taxId: c.tax_id,
      creditLimitUsd: Number(c.credit_limit_usd),
      debtUsd: Number(c.current_debt_usd),
      isActive: c.is_active,
    })),
  };
}

interface OrderDbRow {
  id: string;
  customer_id: string;
  status: string;
  total_usd: number | string;
  exchange_rate_used: number | string;
  erp_order_reference: string | null;
  error_detail: string | null;
  created_at: string;
  channel?: string | null;
  contact_name?: string | null;
  contact_phone?: string | null;
  contact_document?: string | null;
}
export const toOrderRow = (o: OrderDbRow): OrderRow => ({
  id: o.id,
  customerId: o.customer_id,
  status: o.status,
  totalUsd: Number(o.total_usd),
  rateUsed: Number(o.exchange_rate_used),
  erpReference: o.erp_order_reference,
  errorDetail: o.error_detail,
  createdAt: o.created_at,
  channel: o.channel ?? "web",
  contactName: o.contact_name ?? null,
  contactPhone: o.contact_phone ?? null,
  contactDocument: o.contact_document ? maskDocument(o.contact_document) : null,
});

const CHANNEL_LABELS: Record<string, string> = {
  web: "Comprador",
  whatsapp: "WhatsApp",
  web_public: "Pedido público",
  staff: "Tomado por el vendedor",
};
export const channelLabel = (channel: string) => CHANNEL_LABELS[channel] ?? channel;

/** Quién pidió, en una línea para la lista: nombre, cédula parcial y teléfono (lo que haya). */
export const contactSummary = (o: OrderRow): string | null => {
  const parts = [o.contactName, o.contactDocument, o.contactPhone].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
};

export async function fetchOrders(supabase: SupabaseClient, orgId: string): Promise<OrderRow[]> {
  const rows = must(
    await supabase
      .from("web_orders")
      .select(
        "id, customer_id, status, total_usd, exchange_rate_used, erp_order_reference, error_detail, created_at, channel, contact_name, contact_phone, contact_document",
      )
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
      .limit(PANEL_LIST_SIZE),
    "los pedidos",
  );
  return (rows as OrderDbRow[]).map(toOrderRow);
}

interface LogDbRow {
  id: string;
  entity: string;
  direction: string;
  records_processed: number;
  status: string;
  error_detail: string | null;
  created_at: string;
}
export const toSyncLogRow = (l: LogDbRow): SyncLogRow => ({
  id: l.id,
  entity: l.entity,
  direction: l.direction,
  records: l.records_processed,
  status: l.status,
  errorDetail: l.error_detail,
  createdAt: l.created_at,
});

export async function fetchSyncLogs(
  supabase: SupabaseClient,
  orgId: string,
): Promise<SyncLogRow[]> {
  const rows = must(
    await supabase
      .from("sync_logs")
      .select("id, entity, direction, records_processed, status, error_detail, created_at")
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
      .limit(PANEL_LIST_SIZE),
    "la bitácora",
  );
  return (rows as LogDbRow[]).map(toSyncLogRow);
}
