"use client";

import {
  formatBs,
  formatUsd,
  type PublicQuote,
  type StaffCustomer,
  type StaffOrderResult,
} from "@erp-web-bridge/shared-types";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { Alert, BuyIcon, Button, DeleteIcon } from "../../../components/ui";
import { parsePublicQuantity } from "../../../lib/public-order";
import {
  placeStaffOrder,
  quoteStaffOrder,
  searchStaffCustomers,
  searchStaffProducts,
  type StaffProduct,
} from "./actions";

interface Line {
  sku: string;
  name: string;
  quantity: number;
}

const input = "rounded border border-slate-500 px-3 py-2 text-base";

export function StaffOrderForm({ publicHref }: { publicHref: string | null }) {
  const [customerQuery, setCustomerQuery] = useState("");
  const [customers, setCustomers] = useState<StaffCustomer[] | null>(null);
  const [customer, setCustomer] = useState<StaffCustomer | null>(null);
  const [productQuery, setProductQuery] = useState("");
  const [products, setProducts] = useState<StaffProduct[] | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [quote, setQuote] = useState<PublicQuote | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [placed, setPlaced] = useState<StaffOrderResult | null>(null);
  const [searching, startSearching] = useTransition();
  const [sending, startSending] = useTransition();
  // Clave de idempotencia atada al contenido: reintentar tras un corte no duplica; cambiar algo genera otra.
  const key = useRef<{ signature: string; value: string } | null>(null);
  const latest = useRef(0);

  const signature = JSON.stringify([customer?.id, lines.map((l) => [l.sku, l.quantity]), note]);

  // El pedido se vuelve a cotizar en el servidor (con la lista de precios del cliente) cada vez que cambia.
  useEffect(() => {
    const ticket = ++latest.current;
    if (!customer || lines.length === 0) {
      setQuote(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      const result = await quoteStaffOrder(
        customer.id,
        lines.map((l) => ({ sku: l.sku, quantity: l.quantity })),
      );
      if (ticket !== latest.current) return;
      if (result.ok) {
        setError(null);
        setQuote(result.value);
        if (result.value.unavailable.length > 0) {
          setLines((current) => current.filter((l) => !result.value.unavailable.includes(l.sku)));
          setError("Algunos productos ya no están disponibles y se quitaron del pedido.");
        }
      } else setError(result.message);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [customer, lines]);

  if (placed) {
    return (
      <section
        aria-labelledby="placed-title"
        className="rounded-lg border border-emerald-400 bg-emerald-50 p-6"
        data-testid="staff-placed"
      >
        <h2 id="placed-title" className="text-xl font-bold text-emerald-900">
          Pedido creado
        </h2>
        <p className="mt-2">
          Número: <strong data-testid="staff-placed-ref">{placed.reference}</strong> · Cliente:{" "}
          {placed.customer_name}
        </p>
        <p className="mt-1 font-semibold">
          Total: {formatUsd(placed.total_usd)} · {formatBs(placed.total_bs)}
        </p>
        <p className="text-sm text-slate-700">
          Baja al ERP como borrador; la cajera lo cobra al retirarlo.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setPlaced(null);
              setCustomer(null);
              setCustomers(null);
              setCustomerQuery("");
              setLines([]);
              setNote("");
              key.current = null;
            }}
          >
            Hacer otro pedido
          </Button>
          <Link href="/admin#pedidos" className="self-center text-sm underline">
            Ver los pedidos
          </Link>
        </div>
      </section>
    );
  }

  function findCustomers() {
    setError(null);
    startSearching(async () => {
      const result = await searchStaffCustomers(customerQuery);
      if (result.ok) setCustomers(result.value);
      else setError(result.message);
    });
  }

  function findProducts() {
    setError(null);
    startSearching(async () => {
      const result = await searchStaffProducts(productQuery);
      if (result.ok) setProducts(result.value);
      else setError(result.message);
    });
  }

  function addProduct(p: StaffProduct) {
    setLines((current) =>
      current.some((l) => l.sku === p.sku)
        ? current.map((l) => (l.sku === p.sku ? { ...l, quantity: l.quantity + 1 } : l))
        : [...current, { sku: p.sku, name: p.name, quantity: 1 }],
    );
  }

  function submit() {
    if (!customer || lines.length === 0) return;
    setError(null);
    if (!key.current || key.current.signature !== signature) {
      key.current = { signature, value: crypto.randomUUID() };
    }
    const idempotencyKey = key.current.value;
    startSending(async () => {
      const result = await placeStaffOrder({
        customerId: customer.id,
        items: lines.map((l) => ({ sku: l.sku, quantity: l.quantity })),
        note,
        idempotencyKey,
      });
      if (result.ok) setPlaced(result.value);
      else setError(result.message);
    });
  }

  return (
    <div className="flex flex-col gap-8">
      {error && <Alert tone="error">{error}</Alert>}

      <section aria-labelledby="step-customer" className="flex flex-col gap-3">
        <h2 id="step-customer" className="text-lg font-semibold">
          1. Cliente
        </h2>
        {customer ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-300 p-3"
            data-testid="staff-customer"
          >
            <p>
              <strong>{customer.name}</strong>
              <span className="block text-sm text-slate-700">
                {customer.tax_id} · código {customer.code}
              </span>
            </p>
            <Button variant="ghost" size="sm" onClick={() => setCustomer(null)}>
              Cambiar cliente
            </Button>
          </div>
        ) : (
          <form
            className="flex flex-col gap-2"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              findCustomers();
            }}
          >
            <label htmlFor="customer-q" className="text-sm font-medium">
              Cédula, RIF, nombre o código del cliente
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="customer-q"
                value={customerQuery}
                onChange={(e) => setCustomerQuery(e.target.value)}
                maxLength={80}
                autoComplete="off"
                className={`${input} min-w-0 flex-1`}
              />
              <Button type="submit" loading={searching} disabled={customerQuery.trim().length < 2}>
                Buscar
              </Button>
            </div>
            {customers && customers.length === 0 && (
              <p className="text-sm text-slate-800" data-testid="staff-no-customer">
                No hay un cliente con eso.
                {publicHref && (
                  <>
                    {" "}
                    Una persona nueva puede pedir sola en{" "}
                    <Link href={publicHref} className="underline">
                      la página pública
                    </Link>
                    .
                  </>
                )}
              </p>
            )}
            {customers && customers.length > 0 && (
              <ul
                className="divide-y divide-slate-300 rounded border border-slate-300"
                aria-label="Clientes encontrados"
              >
                {customers.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => setCustomer(c)}
                      className="flex w-full flex-col items-start p-3 text-left hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-brand-700"
                    >
                      <span className="font-medium">{c.name}</span>
                      <span className="text-sm text-slate-700">
                        {c.tax_id} · código {c.code}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </form>
        )}
      </section>

      {customer && (
        <section aria-labelledby="step-products" className="flex flex-col gap-3">
          <h2 id="step-products" className="text-lg font-semibold">
            2. Productos
          </h2>
          <form
            className="flex flex-col gap-2"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              findProducts();
            }}
          >
            <label htmlFor="product-q" className="text-sm font-medium">
              Buscar producto por nombre o código
            </label>
            <div className="flex flex-wrap gap-2">
              <input
                id="product-q"
                value={productQuery}
                onChange={(e) => setProductQuery(e.target.value)}
                maxLength={60}
                autoComplete="off"
                className={`${input} min-w-0 flex-1`}
              />
              <Button type="submit" loading={searching} disabled={productQuery.trim().length < 2}>
                Buscar
              </Button>
            </div>
          </form>
          {products && products.length === 0 && (
            <p className="text-sm text-slate-800">No hay productos con eso.</p>
          )}
          {products && products.length > 0 && (
            <ul
              className="divide-y divide-slate-300 rounded border border-slate-300"
              aria-label="Productos encontrados"
            >
              {products.map((p) => (
                <li key={p.sku} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <span>
                    <span className="font-medium">{p.name}</span>
                    <span className="block text-xs text-slate-700">
                      {p.sku} · {p.stock > 0 ? `${p.stock} en existencia` : "Agotado"}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => addProduct(p)}
                    aria-label={`Agregar ${p.name}`}
                  >
                    Agregar
                  </Button>
                </li>
              ))}
            </ul>
          )}

          {lines.length > 0 && (
            <ul
              className="divide-y divide-slate-300 rounded-lg border border-slate-300 bg-white"
              aria-label="Productos del pedido"
            >
              {lines.map((l) => {
                const priced = quote?.items.find((i) => i.sku === l.sku);
                return (
                  <li
                    key={l.sku}
                    className="flex flex-wrap items-center gap-3 p-3"
                    data-testid={`staff-line-${l.sku}`}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-medium">{l.name}</p>
                      <p className="text-xs text-slate-700">
                        {l.sku}
                        {priced ? ` · ${formatUsd(priced.unit_price_usd)} c/u` : ""}
                      </p>
                    </div>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      step={1}
                      defaultValue={l.quantity}
                      key={`${l.sku}-${l.quantity}`}
                      aria-label={`Cantidad de ${l.name}`}
                      onBlur={(e) => {
                        const q = parsePublicQuantity(e.target.value);
                        if (q === null) e.target.value = String(l.quantity);
                        else
                          setLines((c) =>
                            c.map((x) => (x.sku === l.sku ? { ...x, quantity: q } : x)),
                          );
                      }}
                      className="w-20 rounded border border-slate-500 px-2 py-1.5"
                    />
                    <p className="w-24 text-right font-medium">
                      {priced ? formatUsd(priced.line_total_usd) : "…"}
                    </p>
                    <Button
                      variant="ghostDanger"
                      size="sm"
                      onClick={() => setLines((c) => c.filter((x) => x.sku !== l.sku))}
                      aria-label={`Quitar ${l.name}`}
                      icon={<DeleteIcon className="size-4" />}
                    >
                      Quitar
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {customer && lines.length > 0 && (
        <section aria-labelledby="step-confirm" className="flex flex-col gap-3">
          <h2 id="step-confirm" className="text-lg font-semibold">
            3. Confirmar
          </h2>
          {quote && (
            <p className="text-lg font-semibold" data-testid="staff-total">
              Total: {formatUsd(quote.total_usd)} · {formatBs(quote.total_bs)}
              <span className="block text-sm font-normal text-slate-700">
                Precios de la lista de {customer.name}; tasa {formatBs(quote.rate_bs)}.
              </span>
            </p>
          )}
          <div className="flex flex-col gap-1">
            <label htmlFor="staff-note" className="text-sm font-medium">
              Nota para la cajera (opcional)
            </label>
            <textarea
              id="staff-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={300}
              rows={2}
              className={input}
            />
          </div>
          <div>
            <Button
              variant="buy"
              size="lg"
              loading={sending}
              disabled={!quote || quote.items.length === 0}
              onClick={submit}
              icon={<BuyIcon className="size-4" />}
            >
              {sending ? "Creando…" : "Crear pedido"}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
