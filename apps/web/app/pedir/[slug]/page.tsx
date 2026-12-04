import { formatBs, formatUsd } from "@erp-web-bridge/shared-types";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  CartButton,
  CategoryDrawer,
  EmptyState,
  FilterChip,
  LiveSearch,
  LoginLink,
  Pagination,
  ProductImage,
  StockBadge,
  StoreHeader,
} from "../../../components/store";
import { ButtonLink, ChevronLeftIcon, HelpIcon } from "../../../components/ui";
import { stockLabel } from "../../../lib/catalog";
import {
  helpLink,
  pageHref,
  parsePublicParams,
  publicCartScope,
  type PublicParams,
} from "../../../lib/public-order";
import { fetchPublicCatalog } from "../../../lib/public-store";
import { PublicAddToCart } from "./add-to-cart";

type Props = {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const catalog = await fetchPublicCatalog(slug, parsePublicParams({}), 1).catch(() => null);
  return {
    title: catalog ? `Pedir · ${catalog.store.name}` : "Pedir",
    // El enlace lo comparte la tienda con sus clientes: no hace falta que lo indexen los buscadores.
    robots: { index: false, follow: false },
  };
}

export default async function PublicStorePage({ params, searchParams }: Props) {
  const { slug } = await params;
  const filters = parsePublicParams(await searchParams);
  const catalog = await fetchPublicCatalog(slug, filters);
  if (!catalog) notFound();

  const { store } = catalog;
  const pages = Math.max(1, Math.ceil(catalog.total / catalog.limit));
  const help = helpLink(store.help_phone, store.name);
  const href = (change: Partial<PublicParams>) => pageHref(slug, filters, change);

  return (
    <>
      <StoreHeader
        name={store.name}
        home={`/pedir/${slug}`}
        menu={
          <CategoryDrawer
            storeName={store.name}
            all={{
              label: "Todas las categorías",
              href: href({ category: "", page: 1 }),
              active: filters.category === "",
            }}
            categories={catalog.categories.map((c) => ({
              label: c.name,
              href: href({ category: c.name, page: 1 }),
              count: c.count,
              active: filters.category === c.name,
            }))}
            filters={[
              {
                label: "Solo disponibles",
                href: href({ inStock: !filters.inStock, page: 1 }),
                active: filters.inStock,
              },
            ]}
          />
        }
        search={
          <LiveSearch
            label="Buscar producto"
            placeholder="Buscar por nombre o código"
            hidden={{
              ...(filters.category ? { category: filters.category } : {}),
              ...(filters.inStock ? { in_stock: "1" } : {}),
            }}
          />
        }
        actions={
          <>
            {help && (
              <ButtonLink
                href={help}
                variant="ghost"
                size="sm"
                target="_blank"
                rel="noopener noreferrer"
                icon={<HelpIcon className="size-5 text-brand-700" />}
                className="h-11 rounded-full px-3"
                data-testid="help-link"
              >
                <span className="sr-only md:not-sr-only">¿Necesitas ayuda?</span>
              </ButtonLink>
            )}
            <CartButton
              scope={publicCartScope(slug)}
              href={`/pedir/${slug}/pedido`}
              label="Mi pedido"
              testId="cart-link"
            />
            <LoginLink />
          </>
        }
      />
      <main className="mx-auto max-w-6xl px-3 py-5 sm:px-8">
        <Link
          href="/"
          className="mb-3 inline-flex items-center gap-1 text-sm font-medium text-brand-800 hover:underline"
          data-testid="all-stores"
        >
          <ChevronLeftIcon aria-hidden="true" className="size-4" />
          Todas las tiendas
        </Link>
        <section
          aria-label="Cómo funciona"
          className="mb-5 flex flex-col items-start gap-x-4 gap-y-3 rounded-2xl sm:flex-row sm:items-center bg-gradient-to-r from-brand-800 to-brand-600 px-5 py-4 text-white shadow-(--shadow-card)"
        >
          <p className="min-w-0 flex-1 text-base font-medium">
            Arma tu pedido y pásalo a retirar: pagas en la tienda.
          </p>
          <span
            className="inline-flex rounded-full bg-white px-3 py-1 text-sm font-medium text-brand-900"
            data-testid="rate"
          >
            Tasa del día: {formatBs(store.rate_bs)} por USD
          </span>
        </section>

        <div className="mb-4 flex flex-wrap items-center gap-2">
          {filters.category && (
            <FilterChip
              label={filters.category}
              removeHref={href({ category: "", page: 1 })}
              removeLabel={`Quitar la categoría ${filters.category}`}
            />
          )}
          {filters.inStock && (
            <FilterChip
              label="Solo disponibles"
              removeHref={href({ inStock: false, page: 1 })}
              removeLabel="Quitar el filtro Solo disponibles"
            />
          )}
          <p
            className="ml-auto text-sm text-ink-muted"
            aria-live="polite"
            data-testid="result-count"
          >
            {catalog.total === 0
              ? "No encontramos productos con esos filtros."
              : `${catalog.total} producto${catalog.total === 1 ? "" : "s"}`}
          </p>
        </div>

        {catalog.items.length === 0 ? (
          <EmptyState
            clearHref={
              filters.q || filters.category || filters.inStock ? `/pedir/${slug}` : undefined
            }
          >
            No encontramos productos con esos filtros.
          </EmptyState>
        ) : (
          <ul className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 lg:grid-cols-3">
            {catalog.items.map((item) => {
              const stock = stockLabel(item.stock);
              return (
                <li key={item.sku}>
                  <article
                    aria-label={item.name}
                    className="group flex h-full flex-col overflow-hidden rounded-2xl bg-white shadow-(--shadow-card) ring-1 ring-slate-200 transition-shadow hover:shadow-(--shadow-card-hover)"
                  >
                    <div className="relative">
                      <ProductImage src={null} name={item.name} />
                      <StockBadge
                        level={stock.level}
                        text={stock.text}
                        className="absolute top-3 left-3 shadow-sm"
                      />
                    </div>
                    <div className="flex flex-1 flex-col gap-1.5 p-4">
                      {item.category && (
                        <p className="text-xs font-medium tracking-wide text-brand-800 uppercase">
                          {item.category}
                        </p>
                      )}
                      <h2 className="line-clamp-2 min-h-[2.75rem] leading-snug font-semibold">
                        {item.name}
                      </h2>
                      <p className="text-xs text-ink-muted">Código {item.sku}</p>
                      <div className="mt-auto pt-2">
                        <p className="text-2xl leading-none font-bold" data-testid="price-usd">
                          {formatUsd(item.price_usd)}
                        </p>
                        <p className="mt-1 text-sm text-ink-muted" data-testid="price-bs">
                          {formatBs(item.price_bs)}
                        </p>
                      </div>
                      <PublicAddToCart slug={slug} sku={item.sku} name={item.name} />
                    </div>
                  </article>
                </li>
              );
            })}
          </ul>
        )}

        <Pagination
          label="Páginas"
          page={filters.page}
          pageCount={pages}
          prevHref={href({ page: filters.page - 1 })}
          nextHref={href({ page: filters.page + 1 })}
        />
      </main>
    </>
  );
}
