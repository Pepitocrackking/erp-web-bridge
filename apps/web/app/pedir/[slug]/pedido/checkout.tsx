"use client";

import {
  formatBs,
  formatUsd,
  type PublicOrderResult,
  type PublicQuote,
} from "@erp-web-bridge/shared-types";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { Alert, BuyIcon, Button, ButtonLink, DeleteIcon, notify } from "../../../../components/ui";
import {
  parsePublicQuantity,
  publicCartScope,
  type PublicOrderFailure,
} from "../../../../lib/public-order";
import { useCart } from "../../../../lib/use-cart";
import {
  quotePublicCart,
  submitPublicOrder,
  type FieldName,
  type PublicOrderForm,
} from "../actions";

const EMPTY_FORM = { document: "", firstName: "", lastName: "", phone: "", note: "" };

/**
 * La clave de idempotencia va atada al contenido del pedido: si el envío falla a medias (se cortó la red y no sabemos si
 * llegó), reintentar usa la MISMA clave y no se duplica; si la persona cambia algo, la clave cambia.
 */
function keyFor(slug: string, signature: string): string {
  const storageKey = `erpwb.pedir.idem.${slug}`;
  try {
    const saved = JSON.parse(window.localStorage.getItem(storageKey) ?? "null") as {
      key: string;
      signature: string;
    } | null;
    if (saved && saved.signature === signature) return saved.key;
    const key = crypto.randomUUID();
    window.localStorage.setItem(storageKey, JSON.stringify({ key, signature }));
    return key;
  } catch {
    return crypto.randomUUID();
  }
}

function forgetKey(slug: string) {
  try {
    window.localStorage.removeItem(`erpwb.pedir.idem.${slug}`);
  } catch {
    /* sin almacenamiento: nada que olvidar */
  }
}

export function PublicCheckout({
  slug,
  storeName,
  help,
}: {
  slug: string;
  storeName: string;
  help: string | null;
}) {
  const cart = useCart(publicCartScope(slug));
  const [quote, setQuote] = useState<PublicQuote | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [website, setWebsite] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [failure, setFailure] = useState<PublicOrderFailure | null>(null);
  const [placed, setPlaced] = useState<PublicOrderResult | null>(null);
  const [sending, startSending] = useTransition();
  const [hydrated, setHydrated] = useState(false);
  const latest = useRef(0);

  const signature = JSON.stringify(cart.items);
  useEffect(() => setHydrated(true), []);

  // Las líneas (SKU y cantidad) se vuelven a cotizar en el servidor cada vez que cambian.
  useEffect(() => {
    if (!hydrated || placed) return;
    const ticket = ++latest.current;
    if (cart.items.length === 0) {
      setQuote(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      const result = await quotePublicCart(slug, cart.items);
      if (ticket !== latest.current) return;
      if (!result.ok) {
        setLoadError(result.message);
        return;
      }
      setLoadError(null);
      setQuote(result.quote);
      // Lo que ya no existe se quita solo, con aviso.
      if (result.quote.unavailable.length > 0) {
        for (const sku of result.quote.unavailable) cart.remove(sku);
        notify.error("Algunos productos ya no están disponibles y se quitaron del pedido.");
      }
    }, 250);
    return () => window.clearTimeout(timer);
    // `cart.items` cambia de identidad solo cuando cambia el contenido (signature).
  }, [signature, hydrated, placed, slug]);

  if (!hydrated) return <p className="text-slate-700">Cargando tu pedido…</p>;

  const helpButton = help && (
    <ButtonLink href={help} variant="ghost" size="sm" target="_blank" rel="noopener noreferrer">
      ¿Necesitas ayuda?
    </ButtonLink>
  );

  if (placed) {
    return (
      <section
        aria-labelledby="placed-title"
        className="rounded-2xl border border-emerald-400 bg-emerald-50 p-6"
        data-testid="placed"
      >
        <h1 id="placed-title" className="text-2xl font-bold text-emerald-900">
          Pedido recibido
        </h1>
        <p className="mt-2 text-lg">
          Número de pedido: <strong data-testid="placed-ref">{placed.reference}</strong>
        </p>
        <p className="mt-1 font-medium">
          Paga y retira tu pedido en {storeName}. Dile este número a quien te atienda.
        </p>
        <ul className="mt-4 divide-y divide-emerald-200 text-sm">
          {placed.items.map((line) => (
            <li key={line.sku} className="flex justify-between gap-3 py-2">
              <span>
                {line.quantity} × {line.name}
              </span>
              <span>{formatUsd(line.line_total_usd)}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-lg font-semibold" data-testid="placed-total">
          Total: {formatUsd(placed.total_usd)} · {formatBs(placed.total_bs)}
        </p>
        <p className="text-sm text-slate-700">Tasa del día: {formatBs(placed.rate_bs)} por USD.</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <ButtonLink href={`/pedir/${slug}`} variant="secondary">
            Hacer otro pedido
          </ButtonLink>
          {helpButton}
        </div>
      </section>
    );
  }

  if (cart.items.length === 0) {
    return (
      <div>
        <h1 className="mb-4 text-2xl font-bold">Mi pedido</h1>
        <p className="rounded-2xl border border-dashed border-slate-400 bg-white p-8 text-center text-slate-800">
          Tu pedido está vacío.{" "}
          <Link href={`/pedir/${slug}`} className="underline">
            Ver los productos
          </Link>
        </p>
      </div>
    );
  }

  const set = (name: keyof typeof EMPTY_FORM) => (value: string) => {
    setForm((f) => ({ ...f, [name]: value }));
    setFieldErrors((e) => ({ ...e, [name]: undefined }));
  };

  function submit() {
    setFailure(null);
    setFieldErrors({});
    const payload: PublicOrderForm = {
      ...form,
      website,
      items: cart.items,
      idempotencyKey: keyFor(slug, JSON.stringify({ items: cart.items, document: form.document })),
    };
    startSending(async () => {
      const result = await submitPublicOrder(slug, payload);
      if (result.ok) {
        cart.clear();
        forgetKey(slug);
        setPlaced(result.order);
        notify.success("Pedido recibido");
        return;
      }
      setFailure(result.failure);
      if (result.fieldErrors) setFieldErrors(result.fieldErrors);
      if (result.failure.code === "unavailable_products") {
        for (const sku of result.failure.skus ?? []) cart.remove(sku);
      }
    });
  }

  const field = (
    name: keyof typeof EMPTY_FORM,
    label: string,
    opts: { autoComplete: string; inputMode?: "text" | "tel"; hint?: string; maxLength: number },
  ) => {
    const error = fieldErrors[name as FieldName];
    return (
      <div className="flex flex-col gap-1">
        <label htmlFor={`f-${name}`} className="text-sm font-medium">
          {label}
        </label>
        <input
          id={`f-${name}`}
          name={name}
          value={form[name]}
          onChange={(e) => set(name)(e.target.value)}
          autoComplete={opts.autoComplete}
          inputMode={opts.inputMode}
          maxLength={opts.maxLength}
          required
          aria-invalid={error ? true : undefined}
          aria-describedby={
            [opts.hint && `h-${name}`, error && `e-${name}`].filter(Boolean).join(" ") || undefined
          }
          className="rounded-lg border border-slate-500 bg-white px-3 py-2 text-base"
        />
        {opts.hint && (
          <p id={`h-${name}`} className="text-xs text-slate-700">
            {opts.hint}
          </p>
        )}
        {error && (
          <p id={`e-${name}`} role="alert" className="text-sm text-danger-800">
            {error}
          </p>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold">Mi pedido en {storeName}</h1>
        <ButtonLink href={`/pedir/${slug}`} size="sm">
          ← Seguir viendo productos
        </ButtonLink>
      </header>

      {loadError && <Alert tone="error">{loadError}</Alert>}

      <ul className="divide-y divide-slate-300 rounded-lg border border-slate-300 bg-white">
        {(quote?.items ?? []).map((line) => (
          <li
            key={line.sku}
            data-testid={`line-${line.sku}`}
            className="flex flex-wrap items-center justify-between gap-3 p-3"
          >
            <div className="min-w-0 flex-1">
              <p className="font-medium">{line.name}</p>
              <p className="text-xs text-slate-700">
                {line.sku} · {formatUsd(line.unit_price_usd)} c/u
              </p>
            </div>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              defaultValue={line.quantity}
              key={`${line.sku}-${line.quantity}`}
              aria-label={`Cantidad de ${line.name}`}
              onBlur={(e) => {
                const q = parsePublicQuantity(e.target.value);
                if (q === null) e.target.value = String(line.quantity);
                else cart.setQty(line.sku, q);
              }}
              className="w-20 rounded border border-slate-500 px-2 py-1.5"
            />
            <p className="w-24 text-right font-medium" data-testid={`line-usd-${line.sku}`}>
              {formatUsd(line.line_total_usd)}
            </p>
            <Button
              variant="ghostDanger"
              size="sm"
              onClick={() => cart.remove(line.sku)}
              aria-label={`Quitar ${line.name}`}
              icon={<DeleteIcon className="size-4" />}
            >
              Quitar
            </Button>
          </li>
        ))}
      </ul>
      {!quote && !loadError && <p className="text-slate-700">Calculando precios…</p>}

      {quote && (
        <section
          aria-label="Total"
          className="rounded-2xl bg-white p-5 shadow-(--shadow-card) ring-1 ring-slate-200"
        >
          <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1">
            <dt className="font-semibold">Total del pedido</dt>
            <dd className="text-right text-lg font-semibold" data-testid="total-usd">
              {formatUsd(quote.total_usd)}
            </dd>
            <dt className="text-sm text-slate-700">
              En bolívares (tasa {formatBs(quote.rate_bs)})
            </dt>
            <dd className="text-right text-sm" data-testid="total-bs">
              {formatBs(quote.total_bs)}
            </dd>
          </dl>
          <p className="mt-3 text-sm text-slate-800">
            No pagas ahora: pasas por la tienda, pagas y retiras tu pedido.
          </p>
        </section>
      )}

      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2 className="text-lg font-semibold">Tus datos</h2>
        {field("document", "Cédula o RIF", {
          autoComplete: "off",
          hint: "Por ejemplo V-12345678 o J-12345678-9.",
          maxLength: 30,
        })}
        <div className="grid gap-4 sm:grid-cols-2">
          {field("firstName", "Nombre", { autoComplete: "given-name", maxLength: 60 })}
          {field("lastName", "Apellido", { autoComplete: "family-name", maxLength: 60 })}
        </div>
        {field("phone", "Teléfono", {
          autoComplete: "tel",
          inputMode: "tel",
          hint: "Por ejemplo 0412-1234567. Solo lo usa la tienda para tu pedido.",
          maxLength: 30,
        })}
        <div className="flex flex-col gap-1">
          <label htmlFor="f-note" className="text-sm font-medium">
            Nota para la tienda (opcional)
          </label>
          <textarea
            id="f-note"
            value={form.note}
            onChange={(e) => set("note")(e.target.value)}
            maxLength={300}
            rows={2}
            className="rounded-lg border border-slate-500 bg-white px-3 py-2 text-base"
          />
          {fieldErrors.note && (
            <p role="alert" className="text-sm text-danger-800">
              {fieldErrors.note}
            </p>
          )}
        </div>

        {/* Campo trampa: las personas no lo ven ni lo alcanzan con el teclado; un robot que llena todo lo rellena. */}
        <div aria-hidden="true" className="absolute left-[-10000px] h-0 w-0 overflow-hidden">
          <label htmlFor="f-website">No llenar este campo</label>
          <input
            id="f-website"
            name="website"
            tabIndex={-1}
            autoComplete="off"
            value={website}
            onChange={(e) => setWebsite(e.target.value)}
          />
        </div>

        {fieldErrors.items && <Alert tone="error">{fieldErrors.items}</Alert>}
        {failure && (
          <Alert tone="error" data-testid="order-failure">
            <p className="font-medium">{failure.message}</p>
            {failure.code === "rate_limited" && help && (
              <p className="mt-1">
                <a href={help} target="_blank" rel="noopener noreferrer" className="underline">
                  Escríbele a la tienda por WhatsApp
                </a>
              </p>
            )}
          </Alert>
        )}

        <div className="flex flex-wrap items-center gap-4">
          <Button
            type="submit"
            variant="buy"
            size="lg"
            loading={sending}
            disabled={!quote || quote.items.length === 0}
            icon={<BuyIcon className="size-4" />}
          >
            {sending ? "Enviando…" : "Hacer pedido"}
          </Button>
          {helpButton}
        </div>
      </form>
    </div>
  );
}
