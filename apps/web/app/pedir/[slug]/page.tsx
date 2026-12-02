import { formatBs, formatUsd } from "@erp-web-bridge/shared-types";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ButtonLink, SearchIcon } from "../../../components/ui";
import { stockLabel } from "../../../lib/catalog";
import {
  helpLink,
  pageHref,
  parsePublicParams,
  type PublicParams,
} from "../../../lib/public-order";
import { fetchPublicCatalog } from "../../../lib/public-store";
import { PublicAddToCart } from "./add-to-cart";
import { PublicCartLink } from "./cart-link";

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

const STOCK_STYLES = {
  ok: "bg-emerald-100 text-emerald-900",
  low: "bg-amber-100 text-amber-900",
  out: "bg-slate-200 text-slate-700",
} as const;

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
    <main className="mx-auto max-w-6xl p-4 sm:p-8">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">{store.name}</h1>
          <p className="text-sm text-slate-700" data-testid="rate">
            Tasa del día: {formatBs(store.rate_bs)} por USD
          </p>
          <p className="mt-1 text-sm text-slate-700">
            Arma tu pedido y pásalo a retirar: pagas en la tienda.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PublicCartLink slug={slug} />
          {help && (
            <ButtonLink
              href={help}
              variant="ghost"
              size="sm"
              target="_blank"
              rel="noopener noreferrer"
              data-testid="help-link"
            >
              ¿Necesitas ayuda?
            </ButtonLink>
          )}
        </div>
      </header>

      <form
        action={`/pedir/${slug}`}
        method="get"
        role="search"
        className="mb-4 flex flex-wrap items-end gap-2"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1 sm:max-w-md">
          <label htmlFor="q" className="text-sm font-medium">
            Buscar producto
          </label>
          <input
            id="q"
            name="q"
            type="search"
            defaultValue={filters.q}
            maxLength={80}
            placeholder="Nombre o código"
            className="rounded border border-slate-400 px-3 py-2"
          />
        </div>
        {filters.category && <input type="hidden" name="category" value={filters.category} />}
        {filters.inStock && <input type="hidden" name="in_stock" value="1" />}
        <button
          type="submit"
          className="inline-flex items-center gap-2 rounded bg-brand-700 px-4 py-2 font-medium text-white hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
        >
          <SearchIcon className="size-4" aria-hidden="true" />
          Buscar
        </button>
      </form>

      <nav aria-label="Categorías" className="mb-6 flex flex-wrap gap-2 text-sm">
        <Link
          href={href({ category: "", page: 1 })}
          aria-current={filters.category === "" ? "page" : undefined}
          className={`rounded-full border px-3 py-1 ${filters.category === "" ? "border-brand-800 bg-brand-800 text-white" : "border-slate-400 bg-white text-slate-900 hover:bg-slate-100"}`}
        >
          Todas
        </Link>
        {catalog.categories.map((c) => (
          <Link
            key={c.name}
            href={href({ category: c.name, page: 1 })}
            aria-current={filters.category === c.name ? "page" : undefined}
            className={`rounded-full border px-3 py-1 ${filters.category === c.name ? "border-brand-800 bg-brand-800 text-white" : "border-slate-400 bg-white text-slate-900 hover:bg-slate-100"}`}
          >
            {c.name} ({c.count})
          </Link>
        ))}
        <Link
          href={href({ inStock: !filters.inStock, page: 1 })}
          aria-current={filters.inStock ? "true" : undefined}
          className={`rounded-full border px-3 py-1 ${filters.inStock ? "border-brand-800 bg-brand-800 text-white" : "border-slate-400 bg-white text-slate-900 hover:bg-slate-100"}`}
        >
          Solo disponibles
        </Link>
      </nav>

      <p className="mb-3 text-sm text-slate-700" aria-live="polite" data-testid="result-count">
        {catalog.total === 0
          ? "No encontramos productos con esos filtros."
          : `${catalog.total} producto${catalog.total === 1 ? "" : "s"}`}
      </p>

      <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {catalog.items.map((item) => {
          const stock = stockLabel(item.stock);
          return (
            <li key={item.sku}>
              <article
                aria-label={item.name}
                className="flex h-full flex-col rounded-lg border border-slate-300 bg-white p-4"
              >
                <p className="text-xs text-slate-700">
                  {item.sku}
                  {item.category ? ` · ${item.category}` : ""}
                </p>
                <h2 className="font-medium leading-snug">{item.name}</h2>
                <div className="mt-auto flex items-end justify-between gap-2 pt-3">
                  <div>
                    <p className="text-lg font-semibold" data-testid="price-usd">
                      {formatUsd(item.price_usd)}
                    </p>
                    <p className="text-sm text-slate-700" data-testid="price-bs">
                      {formatBs(item.price_bs)}
                    </p>
                  </div>
                  <span
                    className={`rounded px-2 py-1 text-xs font-medium ${STOCK_STYLES[stock.level]}`}
                  >
                    {stock.text}
                  </span>
                </div>
                <PublicAddToCart slug={slug} sku={item.sku} name={item.name} />
              </article>
            </li>
          );
        })}
      </ul>

      {pages > 1 && (
        <nav aria-label="Páginas" className="mt-8 flex items-center justify-center gap-4 text-sm">
          {filters.page > 1 ? (
            <Link href={href({ page: filters.page - 1 })} rel="prev" className="underline">
              ← Anterior
            </Link>
          ) : (
            <span aria-hidden="true" className="text-slate-500">
              ← Anterior
            </span>
          )}
          <span>
            Página {filters.page} de {pages}
          </span>
          {filters.page < pages ? (
            <Link href={href({ page: filters.page + 1 })} rel="next" className="underline">
              Siguiente →
            </Link>
          ) : (
            <span aria-hidden="true" className="text-slate-500">
              Siguiente →
            </span>
          )}
        </nav>
      )}
    </main>
  );
}
