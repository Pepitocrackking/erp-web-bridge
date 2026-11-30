"use client";

import type { Membership } from "../lib/catalog";
import { selectOrganization } from "./org-actions";
import { clearPrivateCache } from "./pwa";

/**
 * Selector de organización para quien pertenece a varias (no se muestra con una sola). Cambiar
 * recarga la página en la nueva organización: precios, existencias, carrito y pedidos son suyos.
 */
export function OrgSwitcher({
  memberships,
  currentOrgId,
  returnTo,
}: {
  memberships: Pick<Membership, "orgId" | "orgName">[];
  currentOrgId: string;
  returnTo: "/catalogo" | "/pedidos" | "/carrito" | "/admin";
}) {
  if (memberships.length < 2) return null;
  return (
    <form
      action={selectOrganization}
      onSubmit={() => clearPrivateCache()}
      className="flex items-center gap-1 text-sm"
    >
      <input type="hidden" name="returnTo" value={returnTo} />
      <label className="flex items-center gap-1">
        <span className="text-slate-600">Empresa</span>
        <select
          name="orgId"
          defaultValue={currentOrgId}
          onChange={(event) => event.currentTarget.form?.requestSubmit()}
          className="rounded border border-slate-300 bg-white px-2 py-1"
        >
          {memberships.map((m) => (
            <option key={m.orgId} value={m.orgId}>
              {m.orgName}
            </option>
          ))}
        </select>
      </label>
      {/* Sin JavaScript el cambio se confirma con este botón. */}
      <noscript>
        <button type="submit" className="rounded border border-slate-300 px-2 py-1">
          Cambiar
        </button>
      </noscript>
    </form>
  );
}
