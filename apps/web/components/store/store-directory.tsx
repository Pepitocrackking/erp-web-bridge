"use client";

import type { PublicStoreListItem } from "@erp-web-bridge/shared-types";
import { useState } from "react";
import { filterStores, STORE_SEARCH_FROM } from "../../lib/store-theme";
import { SearchIcon } from "../ui";
import { StoreCard } from "./store-card";

/** Lista de tiendas de la portada. Con muchas, un buscador filtra mientras se escribe (sin Enter ni botón). */
export function StoreDirectory({ stores }: { stores: PublicStoreListItem[] }) {
  const [query, setQuery] = useState("");
  const shown = filterStores(stores, query);
  const searchable = stores.length >= STORE_SEARCH_FROM;

  return (
    <div className="flex flex-col gap-5">
      {searchable && (
        <div className="relative max-w-md">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3.5 size-5 -translate-y-1/2 text-slate-500"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Buscar tienda"
            placeholder="Buscar tienda por nombre"
            autoComplete="off"
            className="store-search h-11 w-full rounded-full border border-slate-300 bg-white pr-4 pl-11 text-base shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
          />
        </div>
      )}
      {searchable && (
        <p className="text-sm text-ink-muted" aria-live="polite" data-testid="store-count">
          {shown.length === stores.length
            ? `${stores.length} tiendas`
            : `${shown.length} de ${stores.length} tiendas`}
        </p>
      )}
      {shown.length === 0 ? (
        <p className="rounded-2xl bg-white p-6 text-center text-ink-muted ring-1 ring-slate-200">
          Ninguna tienda coincide con «{query.trim()}».
        </p>
      ) : (
        <ul className="grid grid-cols-1 gap-4 min-[520px]:grid-cols-2 lg:grid-cols-3">
          {shown.map((store, i) => (
            <li key={store.slug}>
              <StoreCard
                slug={store.slug}
                name={store.name}
                productCount={store.product_count}
                index={i}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
