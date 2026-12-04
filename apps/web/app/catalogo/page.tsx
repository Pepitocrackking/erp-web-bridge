import { formatBs } from "@erp-web-bridge/shared-types";
import { redirect } from "next/navigation";
import {
  CategoryDrawer,
  EmptyState,
  FilterChip,
  LiveSearch,
  Pagination,
} from "../../components/store";
import { Badge } from "../../components/ui";
import {
  fetchCatalog,
  fetchCategories,
  fetchMembershipChoice,
  parseCatalogParams,
  type CatalogParams,
} from "../../lib/catalog";
import { createClient } from "../../lib/supabase/server";
import { cartScope } from "../../lib/cart";
import { BuyerHeader } from "../buyer-header";
import { CatalogLive } from "./catalog-live";
import { ProductCard } from "./product-card";

export const metadata = { title: "Catálogo · ERP Web Bridge" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Enlace del catálogo con los filtros vigentes, cambiando solo lo indicado. */
function href(params: CatalogParams, change: Partial<CatalogParams>): string {
  const next = { ...params, ...change };
  const query = new URLSearchParams();
  if (next.q) query.set("q", next.q);
  if (next.category) query.set("category", next.category);
  if (next.page > 1) query.set("page", String(next.page));
  const text = query.toString();
  return text ? `/catalogo?${text}` : "/catalogo";
}

export default async function CatalogPage({ searchParams }: { searchParams: SearchParams }) {
  const params = parseCatalogParams(await searchParams);
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { current: membership, all: memberships } = await fetchMembershipChoice(supabase, user.id);
  // Sin empresa todavía: pedir acceso (o ver el estado de la solicitud).
  if (!membership) redirect("/acceso");

  const buyer = membership.role === "customer";
  const [catalog, categories] = await Promise.all([
    fetchCatalog(supabase, membership, params),
    fetchCategories(supabase, membership.orgId),
  ]);

  return (
    <>
      <BuyerHeader
        userId={user.id}
        membership={membership}
        memberships={memberships}
        returnTo="/catalogo"
        menu={
          <CategoryDrawer
            storeName={membership.orgName}
            all={{
              label: "Todas las categorías",
              href: href(params, { category: "", page: 1 }),
              active: params.category === "",
            }}
            categories={categories.map((c) => ({
              label: c.category,
              href: href(params, { category: c.category, page: 1 }),
              count: c.count,
              active: params.category === c.category,
            }))}
          />
        }
        search={
          <LiveSearch
            label="Buscar productos"
            placeholder="Buscar por nombre o código"
            hidden={params.category ? { category: params.category } : {}}
          />
        }
      />
      <main className="mx-auto max-w-6xl px-3 py-5 sm:px-8">
        <CatalogLive orgId={membership.orgId} />
        <div className="mb-5 flex flex-wrap items-center gap-2">
          <Badge tone="info" size="md" data-testid="rate">
            Tasa del día: {formatBs(membership.rateBs)} por USD
          </Badge>
          {params.category && (
            <FilterChip
              label={params.category}
              removeHref={href(params, { category: "", page: 1 })}
              removeLabel={`Quitar la categoría ${params.category}`}
            />
          )}
          <p className="ml-auto text-sm text-ink-muted" data-testid="result-count">
            {catalog.total === 1 ? "1 producto" : `${catalog.total} productos`}
          </p>
        </div>

        {catalog.items.length === 0 ? (
          <EmptyState
            clearHref={params.q || params.category ? "/catalogo" : undefined}
            clearLabel="Quitar los filtros"
          >
            No hay productos que coincidan con la búsqueda.
          </EmptyState>
        ) : (
          <ul className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {catalog.items.map((item) => (
              <li key={item.id}>
                <ProductCard
                  item={item}
                  buyerId={buyer ? cartScope(user.id, membership.orgId) : undefined}
                />
              </li>
            ))}
          </ul>
        )}

        <Pagination
          label="Paginación"
          page={catalog.page}
          pageCount={catalog.pageCount}
          prevHref={href(params, { page: catalog.page - 1 })}
          nextHref={href(params, { page: catalog.page + 1 })}
        />
      </main>
    </>
  );
}
