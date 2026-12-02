import { normalizeLocalPhone } from "@erp-web-bridge/shared-types";

/** Ajustes de «Pedidos públicos» (Fase 22.4): lo que escribe el administrador, ya validado. Puro y probable. */

export interface PublicSettingsInput {
  enabled: boolean;
  customerId: string | null;
  helpPhone: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PublicSettingsResult =
  | { ok: true; value: PublicSettingsInput }
  | { ok: false; field: "customer" | "phone"; message: string };

/**
 * Valida el formulario. Sin cliente genérico no se puede activar (la base también lo exige); el teléfono de ayuda se
 * acepta como lo escribe la gente (0286-…, +58 …) y se guarda en formato internacional.
 */
export function parsePublicSettings(form: {
  enabled: unknown;
  customerId: unknown;
  helpPhone: unknown;
}): PublicSettingsResult {
  const enabled = form.enabled === "on" || form.enabled === "true";
  const customerRaw = String(form.customerId ?? "").trim();
  if (customerRaw !== "" && !UUID.test(customerRaw)) {
    return { ok: false, field: "customer", message: "Elige un cliente de la lista." };
  }
  const customerId = customerRaw === "" ? null : customerRaw;
  if (enabled && customerId === null) {
    return {
      ok: false,
      field: "customer",
      message: "Para activar los pedidos públicos elige el cliente «consumidor final» del ERP.",
    };
  }
  const phoneRaw = String(form.helpPhone ?? "").trim();
  let helpPhone: string | null = null;
  if (phoneRaw !== "") {
    helpPhone = normalizeLocalPhone(phoneRaw);
    if (helpPhone === null) {
      return {
        ok: false,
        field: "phone",
        message: "Escribe un teléfono válido, por ejemplo 0286-9234567 o +58 414 1234567.",
      };
    }
  }
  return { ok: true, value: { enabled, customerId, helpPhone } };
}

/** Dirección pública de la tienda: `https://dominio/pedir/<slug>` (el dominio sale de la petición). */
export function publicStoreUrl(origin: string, slug: string): string {
  return `${origin.replace(/\/+$/, "")}/pedir/${slug}`;
}

/** Cliente que parece el «consumidor final» del ERP: va primero en la lista para elegirlo. */
export const looksGeneric = (name: string) =>
  /consumidor|contado|gen[eé]ric|p[uú]blico general/i.test(name);
