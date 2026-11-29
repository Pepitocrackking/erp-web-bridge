import Link from "next/link";
import { redirect } from "next/navigation";
import { formatUsd } from "@erp-web-bridge/shared-types";
import { fetchMembership } from "../../../lib/catalog";
import {
  fetchCustomerAssignments,
  fetchPriceLists,
  fetchProductPricing,
  PRICING_PAGE_SIZE,
} from "../../../lib/pricing-admin";
import { createClient } from "../../../lib/supabase/server";
import { SignOutButton } from "../../sign-out-button";
import {
  addTier,
  assignList,
  createList,
  deleteList,
  deleteTier,
  renameList,
  saveListPrice,
} from "./actions";

export const metadata = { title: "Precios y listas · ERP Web Bridge" };

const input = "rounded border border-slate-300 px-2 py-1.5 font-normal";
const primary =
  "rounded bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700";
const danger =
  "rounded border border-red-700 px-3 py-1.5 text-sm font-medium text-red-700 hover:bg-red-50";

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
const usd = (n: number) => formatUsd(n);
const qty = (n: number) => String(n).replace(".", ",");

export default async function PricingPage({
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
  const q = one(params.q).slice(0, 80);
  const cq = one(params.cq).slice(0, 80);

  const lists = await fetchPriceLists(supabase, membership.orgId);
  const selected = lists.find((l) => l.id === one(params.list)) ?? null;
  const [customers, products] = await Promise.all([
    fetchCustomerAssignments(supabase, membership.orgId, cq),
    selected
      ? fetchProductPricing(supabase, membership.orgId, selected.id, q)
      : Promise.resolve([]),
  ]);
  const listName = new Map(lists.map((l) => [l.id, `${l.code} · ${l.name}`]));
  const ctx = (
    <>
      {selected && <input type="hidden" name="list" value={selected.id} />}
      {q && <input type="hidden" name="q" value={q} />}
      {cq && <input type="hidden" name="cq" value={cq} />}
    </>
  );

  return (
    <main className="mx-auto max-w-5xl p-4 sm:p-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Precios y listas</h1>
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

      <section aria-labelledby="listas" className="mb-10">
        <h2 id="listas" className="mb-2 text-lg font-semibold">
          Listas de precio
        </h2>
        <p className="mb-3 text-sm text-slate-600">
          El agente solo sincroniza el precio base del ERP. Las listas, sus precios y los tramos por
          volumen se gestionan aquí. Un cliente sin lista paga el precio base y sin tramos.
        </p>
        <ul className="mb-4 flex flex-col gap-2">
          {lists.map((l) => (
            <li
              key={l.id}
              data-testid="price-list"
              aria-label={l.code}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-3"
            >
              <div>
                <p className="font-medium">
                  {l.code} · {l.name}
                  {l.isDefault && (
                    <span className="ml-2 rounded bg-slate-100 px-2 py-0.5 text-xs">
                      por defecto
                    </span>
                  )}
                </p>
                <p className="text-sm text-slate-600">
                  {l.customers} cliente(s) · {l.pricedProducts} producto(s) con precio propio
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href={`/admin/precios?list=${l.id}`}
                  className="text-sm underline"
                  aria-current={selected?.id === l.id ? "true" : undefined}
                >
                  Precios y tramos
                </Link>
                <form action={renameList} className="flex gap-1">
                  {ctx}
                  <input type="hidden" name="listId" value={l.id} />
                  <input
                    name="name"
                    defaultValue={l.name}
                    aria-label={`Nombre de la lista ${l.code}`}
                    maxLength={120}
                    className={input}
                  />
                  <button className={primary}>Renombrar</button>
                </form>
                {!l.isDefault && (
                  <form action={deleteList}>
                    {ctx}
                    <input type="hidden" name="listId" value={l.id} />
                    <button className={danger}>Eliminar</button>
                  </form>
                )}
              </div>
            </li>
          ))}
        </ul>
        <form
          action={createList}
          className="flex flex-wrap items-end gap-2"
          aria-label="Nueva lista"
        >
          {ctx}
          <label className="flex flex-col gap-1 text-sm font-medium">
            Código
            <input name="code" required maxLength={40} className={input} />
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            Nombre
            <input name="name" required maxLength={120} className={input} />
          </label>
          <button className={primary}>Crear lista</button>
        </form>
      </section>

      <section aria-labelledby="clientes" className="mb-10">
        <h2 id="clientes" className="mb-2 text-lg font-semibold">
          Lista de cada cliente
        </h2>
        <form method="get" className="mb-3 flex gap-2" aria-label="Buscar cliente">
          {selected && <input type="hidden" name="list" value={selected.id} />}
          {q && <input type="hidden" name="q" value={q} />}
          <input
            name="cq"
            defaultValue={cq}
            placeholder="Buscar cliente por nombre o código"
            aria-label="Buscar cliente"
            className={`${input} flex-1`}
          />
          <button className={primary}>Buscar</button>
        </form>
        <ul className="flex flex-col gap-2">
          {customers.map((c) => (
            <li
              key={c.id}
              data-testid="customer-row"
              aria-label={c.code}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-3"
            >
              <p className="font-medium">
                {c.code} · {c.name}
              </p>
              <form action={assignList} className="flex items-center gap-2">
                {ctx}
                <input type="hidden" name="customerId" value={c.id} />
                <select
                  name="priceListId"
                  defaultValue={c.priceListId ?? ""}
                  aria-label={`Lista de ${c.code}`}
                  className={input}
                >
                  <option value="">Sin lista (precio base)</option>
                  {lists.map((l) => (
                    <option key={l.id} value={l.id}>
                      {listName.get(l.id)}
                    </option>
                  ))}
                </select>
                <button className={primary}>Asignar</button>
              </form>
            </li>
          ))}
          {customers.length === 0 && (
            <li className="rounded border border-dashed border-slate-300 p-4 text-center text-sm text-slate-600">
              Ningún cliente coincide.
            </li>
          )}
        </ul>
        <p className="mt-2 text-xs text-slate-500">
          Se muestran hasta 50 clientes: usa la búsqueda.
        </p>
      </section>

      <section aria-labelledby="productos">
        <h2 id="productos" className="mb-2 text-lg font-semibold">
          Precios y tramos por producto
        </h2>
        {/* La clave remonta el formulario al cambiar la lista: un <select> no vuelve a leer su defaultValue. */}
        <form
          key={`${selected?.id ?? "none"}|${q}`}
          method="get"
          className="mb-3 flex flex-wrap items-end gap-2"
          aria-label="Elegir lista"
        >
          {cq && <input type="hidden" name="cq" value={cq} />}
          <label className="flex flex-col gap-1 text-sm font-medium">
            Lista
            <select name="list" defaultValue={selected?.id ?? ""} className={input}>
              <option value="">Elige una lista…</option>
              {lists.map((l) => (
                <option key={l.id} value={l.id}>
                  {listName.get(l.id)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium">
            Producto (nombre o código)
            <input name="q" defaultValue={q} className={input} />
          </label>
          <button className={primary}>Ver</button>
        </form>

        {!selected ? (
          <p className="rounded border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600">
            Elige una lista para ver y editar sus precios y tramos.
          </p>
        ) : (
          <>
            <p className="mb-2 text-sm text-slate-600">
              Lista <strong>{listName.get(selected.id)}</strong>. Un precio vacío cobra el precio
              base. Los tramos son por lista: desde N unidades, ese precio unitario.
            </p>
            <ul className="flex flex-col gap-3">
              {products.map((p) => (
                <li
                  key={p.id}
                  data-testid="product-pricing"
                  aria-label={p.sku}
                  className="rounded border border-slate-200 p-3"
                >
                  <p className="font-medium">
                    {p.sku} · {p.name}
                  </p>
                  <p className="mb-2 text-sm text-slate-600">Precio base: {usd(p.basePriceUsd)}</p>
                  <form action={saveListPrice} className="mb-2 flex flex-wrap items-end gap-2">
                    {ctx}
                    <input type="hidden" name="productId" value={p.id} />
                    <label className="flex flex-col gap-1 text-sm font-medium">
                      Precio en la lista (USD)
                      <input
                        name="priceUsd"
                        defaultValue={p.listPriceUsd === null ? "" : qty(p.listPriceUsd)}
                        placeholder={qty(p.basePriceUsd)}
                        inputMode="decimal"
                        className={`${input} w-32`}
                      />
                    </label>
                    <button className={primary}>Guardar precio</button>
                  </form>
                  <ul className="mb-2 flex flex-col gap-1" aria-label={`Tramos de ${p.sku}`}>
                    {p.tiers.map((t) => (
                      <li key={t.id} data-testid="tier" className="flex items-center gap-3 text-sm">
                        <span>
                          Desde {qty(t.minQuantity)} unidades: <strong>{usd(t.priceUsd)}</strong>
                        </span>
                        <form action={deleteTier}>
                          {ctx}
                          <input type="hidden" name="tierId" value={t.id} />
                          <button className="text-red-700 underline">Quitar</button>
                        </form>
                      </li>
                    ))}
                    {p.tiers.length === 0 && (
                      <li className="text-sm text-slate-500">Sin tramos por volumen.</li>
                    )}
                  </ul>
                  <form action={addTier} className="flex flex-wrap items-end gap-2">
                    {ctx}
                    <input type="hidden" name="productId" value={p.id} />
                    <label className="flex flex-col gap-1 text-sm font-medium">
                      Desde (unidades)
                      <input
                        name="minQuantity"
                        required
                        inputMode="decimal"
                        className={`${input} w-28`}
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-sm font-medium">
                      Precio unitario (USD)
                      <input
                        name="priceUsd"
                        required
                        inputMode="decimal"
                        className={`${input} w-32`}
                      />
                    </label>
                    <button className={primary}>Agregar tramo</button>
                  </form>
                </li>
              ))}
              {products.length === 0 && (
                <li className="rounded border border-dashed border-slate-300 p-4 text-center text-sm text-slate-600">
                  Ningún producto coincide.
                </li>
              )}
            </ul>
            <p className="mt-2 text-xs text-slate-500">
              Se muestran hasta {PRICING_PAGE_SIZE} productos: usa la búsqueda.
            </p>
          </>
        )}
      </section>
    </main>
  );
}
