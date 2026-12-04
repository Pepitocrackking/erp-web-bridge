import { formatBs, formatUsd } from "@erp-web-bridge/shared-types";
import { ProductImage, StockBadge } from "../../components/store";
import type { CatalogItem } from "../../lib/catalog";
import { AddToCart } from "./add-to-cart";

/** `buyerId`: solo los compradores ven el botón de agregar al carrito. */
export function ProductCard({ item, buyerId }: { item: CatalogItem; buyerId?: string }) {
  return (
    <article
      aria-label={item.name}
      className="group flex h-full flex-col overflow-hidden rounded-2xl bg-white shadow-(--shadow-card) ring-1 ring-slate-200 transition-shadow hover:shadow-(--shadow-card-hover)"
    >
      <div className="relative">
        <ProductImage src={item.imageUrl} name={item.name} />
        <StockBadge
          level={item.stock.level}
          text={item.stock.text}
          className="absolute top-3 left-3 shadow-sm"
        />
      </div>
      <div className="flex flex-1 flex-col gap-1.5 p-4">
        {item.category && (
          <p className="text-xs font-medium tracking-wide text-brand-800 uppercase">
            {item.category}
          </p>
        )}
        <h2 className="line-clamp-2 min-h-[2.75rem] leading-snug font-semibold text-ink">
          {item.name}
        </h2>
        <p className="text-xs text-ink-muted">Código {item.sku}</p>
        {item.description && (
          <p className="line-clamp-2 text-sm text-ink-muted">{item.description}</p>
        )}
        <div className="mt-auto pt-2">
          <p className="text-2xl leading-none font-bold text-ink" data-testid="price-usd">
            {formatUsd(item.priceUsd)}
          </p>
          <p className="mt-1 text-sm text-ink-muted" data-testid="price-bs">
            {formatBs(item.priceBs)}
          </p>
        </div>
        {item.tiers.length > 0 && (
          <ul
            data-testid="tier-list"
            aria-label={`Precios por volumen de ${item.name}`}
            className="rounded-lg bg-brand-50 p-2 text-xs text-brand-900"
          >
            {item.tiers.map((t) => (
              <li key={t.minQuantity} data-testid="tier-item">
                Desde {String(t.minQuantity).replace(".", ",")} unidades:{" "}
                <strong>{formatUsd(t.priceUsd)}</strong> c/u
              </li>
            ))}
          </ul>
        )}
        {buyerId && (
          <AddToCart
            userId={buyerId}
            sku={item.sku}
            name={item.name}
            pricing={item.pricing}
            rateBs={item.rateBs}
            disabled={item.stock.level === "out"}
          />
        )}
      </div>
    </article>
  );
}
