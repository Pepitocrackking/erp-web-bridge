"use client";

import { formatBs, formatUsd } from "@erp-web-bridge/shared-types";
import { useEffect, useRef, useState, useTransition } from "react";
import {
  Alert,
  BuyIcon,
  Button,
  ButtonLink,
  CartIcon,
  DeleteIcon,
  notify,
  useConfirm,
} from "../../components/ui";
import { tierNotes, type Quote } from "../../lib/quote";
import type { OrderFailure } from "../../lib/orders";
import { useCart } from "../../lib/use-cart";
import { placeOrder, quoteCart, type PlacedOrder } from "./actions";

export function CartView({ userId, orgName }: { userId: string; orgName: string }) {
  const cart = useCart(userId);
  const ask = useConfirm();
  const [quote, setQuote] = useState<Quote | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [failure, setFailure] = useState<OrderFailure | null>(null);
  const [placed, setPlaced] = useState<PlacedOrder | null>(null);
  const [notes, setNotes] = useState("");
  const [sending, startSending] = useTransition();
  const [hydrated, setHydrated] = useState(false);
  const latest = useRef(0);

  // Las líneas del carrito (SKU y cantidad) se vuelven a cotizar en el servidor cada vez que cambian.
  const signature = JSON.stringify(cart.items);
  useEffect(() => setHydrated(true), []);
  useEffect(() => {
    if (!hydrated || placed) return;
    const ticket = ++latest.current;
    if (cart.items.length === 0) {
      setQuote(null);
      return;
    }
    // Pequeña espera para no cotizar en cada tecla al cambiar una cantidad.
    const timer = window.setTimeout(async () => {
      const result = await quoteCart(cart.items);
      if (ticket !== latest.current) return; // llegó tarde: ya hay una cotización más nueva
      if (result.ok) {
        setQuote(result.quote);
        setLoadError(null);
      } else {
        setLoadError(result.message);
      }
    }, 250);
    return () => window.clearTimeout(timer);
    // `cart.items` cambia de identidad solo cuando cambia el contenido (signature).
  }, [signature, hydrated, placed]);

  if (!hydrated) return <p className="text-slate-600">Cargando carrito…</p>;

  if (placed) {
    return (
      <section
        aria-label="Pedido enviado"
        className="rounded-2xl border border-emerald-300 bg-emerald-50 p-6"
      >
        <h2 className="text-xl font-bold text-emerald-900">Pedido recibido</h2>
        <p className="mt-2" data-testid="placed-total">
          Total: {formatUsd(placed.totalUsd)} · {formatBs(placed.totalBs)}
        </p>
        <p className="text-sm text-slate-700">
          Referencia: <span data-testid="placed-id">{placed.id.slice(0, 8)}</span>. {orgName} lo
          recibirá como borrador en su sistema para aprobarlo.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <ButtonLink href="/catalogo" variant="secondary" icon={<CartIcon className="size-4" />}>
            Seguir comprando
          </ButtonLink>
          <ButtonLink href="/pedidos">Ver mis pedidos</ButtonLink>
        </div>
      </section>
    );
  }

  if (cart.items.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-12 text-center">
        <span className="inline-flex size-14 items-center justify-center rounded-full bg-brand-50 text-brand-700">
          <CartIcon aria-hidden="true" className="size-7" />
        </span>
        <p className="text-ink-muted">Tu carrito está vacío.</p>
        <ButtonLink href="/catalogo" variant="primary">
          Ver el catálogo
        </ButtonLink>
      </div>
    );
  }

  const blocked =
    !quote || quote.exceedsCredit || quote.unavailableSkus.length > 0 || quote.lines.length === 0;

  function submit() {
    setFailure(null);
    startSending(async () => {
      const result = await placeOrder(cart.items, notes);
      if (result.ok) {
        cart.clear();
        setPlaced(result.order);
        notify.success("Pedido recibido");
      } else {
        setFailure(result.failure);
      }
    });
  }

  return (
    <div className="flex flex-col gap-6">
      {loadError && <Alert tone="error">{loadError}</Alert>}

      {quote && quote.unavailableSkus.length > 0 && (
        <Alert tone="warning">
          <p>Estos productos ya no están disponibles y hay que quitarlos para enviar el pedido:</p>
          <ul className="mt-1 list-inside list-disc">
            {quote.unavailableSkus.map((sku) => (
              <li key={sku}>
                {sku}{" "}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => cart.remove(sku)}
                  icon={<DeleteIcon className="size-4" />}
                >
                  Quitar
                </Button>
              </li>
            ))}
          </ul>
        </Alert>
      )}

      <div className="overflow-hidden rounded-2xl bg-white p-3 shadow-(--shadow-card) ring-1 ring-slate-200 sm:p-5">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Productos del carrito</caption>
          <thead className="max-sm:sr-only">
            <tr className="border-b border-slate-300 text-xs tracking-wide text-ink-muted uppercase">
              <th scope="col" className="py-2">
                Producto
              </th>
              <th scope="col">Precio</th>
              <th scope="col">Cantidad</th>
              <th scope="col" className="text-right">
                Subtotal
              </th>
              <th scope="col">
                <span className="sr-only">Quitar</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {(quote?.lines ?? []).map((line) => (
              <tr
                key={line.sku}
                className="border-b border-slate-200 align-top max-sm:grid max-sm:grid-cols-2 max-sm:gap-x-3 max-sm:gap-y-2 max-sm:py-3"
                data-testid={`line-${line.sku}`}
              >
                <td className="py-3 max-sm:col-span-2 max-sm:py-0">
                  <p className="font-medium">{line.name}</p>
                  <p className="text-xs text-slate-500">{line.sku}</p>
                  {line.stockWarning && (
                    <p className="text-xs text-amber-700">{line.stockWarning}</p>
                  )}
                </td>
                <td className="max-sm:text-sm">
                  <span className="text-xs text-ink-muted sm:hidden">Precio: </span>
                  {formatUsd(line.unitUsd)}
                  <br />
                  <span className="text-xs text-slate-600">{formatBs(line.unitBs)}</span>
                  {(() => {
                    const notes = tierNotes(line);
                    return (
                      <>
                        {notes.applied && (
                          <p
                            data-testid={`tier-applied-${line.sku}`}
                            className="mt-1 text-xs text-emerald-700"
                          >
                            {notes.applied}
                          </p>
                        )}
                        {notes.next && (
                          <p
                            data-testid={`tier-next-${line.sku}`}
                            className="mt-1 text-xs text-sky-700"
                          >
                            {notes.next}
                          </p>
                        )}
                      </>
                    );
                  })()}
                </td>
                <td>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    defaultValue={line.quantity}
                    key={`${line.sku}-${line.quantity}`}
                    aria-label={`Cantidad de ${line.name}`}
                    onBlur={(e) => cart.setQty(line.sku, Number(e.target.value))}
                    className="w-20 rounded-lg border border-slate-300 px-2 py-1.5"
                  />
                </td>
                <td className="text-right max-sm:self-end">
                  <span data-testid={`line-usd-${line.sku}`} className="font-semibold">
                    {formatUsd(line.lineUsd)}
                  </span>
                  <br />
                  <span className="text-xs text-slate-600">{formatBs(line.lineBs)}</span>
                </td>
                <td className="pl-2 text-right max-sm:col-span-2 max-sm:pl-0">
                  <Button
                    variant="ghostDanger"
                    size="sm"
                    onClick={() => cart.remove(line.sku)}
                    aria-label={`Quitar ${line.name}`}
                    icon={<DeleteIcon className="size-4" />}
                  >
                    Quitar
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {!quote && !loadError && <p className="text-slate-600">Calculando precios…</p>}

      {quote && (
        <section
          aria-label="Resumen"
          className="rounded-2xl bg-white p-5 shadow-(--shadow-card) ring-1 ring-slate-200"
        >
          <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm">
            <dt className="font-semibold">Total del pedido</dt>
            <dd className="text-right text-xl font-bold" data-testid="total-usd">
              {formatUsd(quote.totalUsd)}
            </dd>
            <dt className="text-slate-600">En bolívares (tasa {formatBs(quote.rateBs)})</dt>
            <dd className="text-right text-slate-600" data-testid="total-bs">
              {formatBs(quote.totalBs)}
            </dd>
            <dt className="mt-2 text-slate-600">Tu crédito disponible</dt>
            <dd className="mt-2 text-right" data-testid="credit-available">
              {formatUsd(quote.credit.availableUsd)}
            </dd>
            <dt className="text-xs text-slate-500">
              Límite {formatUsd(quote.credit.limitUsd)} − deuda {formatUsd(quote.credit.debtUsd)} −
              pedidos en curso {formatUsd(quote.credit.pendingUsd)}
            </dt>
            <dd />
          </dl>
          {quote.exceedsCredit && (
            <Alert tone="error" className="mt-3" data-testid="over-credit">
              Este pedido supera tu crédito disponible por {formatUsd(quote.overByUsd)}. Reduce
              cantidades o quita productos para poder enviarlo.
            </Alert>
          )}
        </section>
      )}

      <label className="flex flex-col gap-1 text-sm font-medium">
        Notas para el proveedor (opcional)
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          maxLength={500}
          rows={2}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 font-normal"
        />
      </label>

      {failure && (
        <Alert tone="error" data-testid="order-failure">
          <p className="font-medium">{failure.message}</p>
          {failure.code === "credit_limit_exceeded" && (
            <p>
              Pedido {formatUsd(failure.credit.orderTotalUsd)}; crédito disponible{" "}
              {formatUsd(failure.credit.availableUsd)}.
            </p>
          )}
        </Alert>
      )}

      <div className="flex flex-wrap items-center gap-4">
        <Button
          variant="buy"
          onClick={submit}
          disabled={blocked}
          loading={sending}
          icon={<BuyIcon className="size-4" />}
        >
          {sending ? "Enviando…" : "Confirmar pedido"}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={async () => {
            const accepted = await ask({
              title: "¿Vaciar el carrito?",
              message: "Se quitarán todos los productos. No se puede deshacer.",
              confirmLabel: "Sí, vaciar",
              tone: "danger",
            });
            if (accepted) cart.clear();
          }}
          icon={<DeleteIcon className="size-4" />}
        >
          Vaciar carrito
        </Button>
        <ButtonLink href="/catalogo" size="sm">
          Seguir comprando
        </ButtonLink>
      </div>
    </div>
  );
}
