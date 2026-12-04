import type { Metadata } from "next";
import Link from "next/link";
import { StoreDirectory } from "../components/store";
import { ButtonLink, LoginIcon, StoreIcon } from "../components/ui";
import { fetchPublicStores } from "../lib/public-store";
import { createClient } from "../lib/supabase/server";

export const metadata: Metadata = {
  title: "Tiendas · ERP Web Bridge",
  description: "Elige una tienda, arma tu pedido y págalo al retirar. Sin crear cuenta.",
};

/**
 * Portada de la plataforma (Fase 25). El cliente natural elige una tienda y pide sin ver nunca el login; el mayorista
 * tiene «Iniciar sesión» arriba a la derecha (y, si ya entró, «Mi catálogo»).
 */
export default async function Home() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const stores = await fetchPublicStores();

  return (
    <div className="min-h-screen bg-canvas">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 shadow-(--shadow-header) backdrop-blur supports-[backdrop-filter]:bg-white/85">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-3 py-2 sm:px-8">
          <Link href="/" className="flex min-w-0 items-center gap-2 text-brand-900">
            <span
              aria-hidden="true"
              className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-brand-600 to-brand-800 text-white"
            >
              <StoreIcon className="size-5" />
            </span>
            <span className="truncate text-lg font-bold sm:text-xl">ERP Web Bridge</span>
          </Link>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {user ? (
              <ButtonLink
                href="/catalogo"
                size="sm"
                icon={<StoreIcon className="size-4" />}
                className="h-10 rounded-full px-4"
                data-testid="home-account"
              >
                Mi catálogo
              </ButtonLink>
            ) : (
              <ButtonLink
                href="/login"
                variant="secondary"
                size="sm"
                icon={<LoginIcon className="size-4" />}
                className="h-10 rounded-full px-4"
                data-testid="home-login"
              >
                Iniciar sesión
              </ButtonLink>
            )}
          </div>
        </div>
      </header>

      <section
        aria-label="Bienvenida"
        className="relative overflow-hidden bg-gradient-to-br from-brand-900 via-brand-800 to-teal-700 text-white"
      >
        <span
          aria-hidden="true"
          className="store-float pointer-events-none absolute -top-16 -right-10 size-64 rounded-full bg-white/10"
        />
        <span
          aria-hidden="true"
          style={{ animationDelay: "-3s" }}
          className="store-float pointer-events-none absolute -bottom-24 left-1/4 size-72 rounded-full bg-white/5"
        />
        <span
          aria-hidden="true"
          style={{ animationDelay: "-5s" }}
          className="store-float pointer-events-none absolute top-10 left-8 hidden size-24 rounded-full bg-white/10 sm:block"
        />
        <div className="relative mx-auto max-w-6xl px-3 py-12 sm:px-8 sm:py-16">
          <h1 className="max-w-2xl text-3xl leading-tight font-bold sm:text-5xl">
            Pide en la tienda que quieras
          </h1>
          <p className="mt-4 max-w-xl text-lg text-white/90">
            Elige una tienda, arma tu pedido y págalo cuando lo retires. No necesitas crear una
            cuenta.
          </p>
        </div>
      </section>

      <main className="mx-auto max-w-6xl px-3 py-8 sm:px-8">
        <section aria-labelledby="tiendas-titulo" className="flex flex-col gap-5">
          <h2 id="tiendas-titulo" className="text-2xl font-bold">
            Tiendas
          </h2>
          {stores === null ? (
            <p
              role="alert"
              className="rounded-2xl bg-white p-6 text-center text-ink-muted ring-1 ring-slate-200"
            >
              No pudimos cargar las tiendas ahora mismo. Intenta de nuevo en un momento.
            </p>
          ) : stores.length === 0 ? (
            <p
              className="rounded-2xl bg-white p-6 text-center text-ink-muted ring-1 ring-slate-200"
              data-testid="no-stores"
            >
              Todavía no hay tiendas que reciban pedidos por aquí.
            </p>
          ) : (
            <StoreDirectory stores={stores} />
          )}
        </section>

        {!user && (
          <section
            aria-labelledby="mayoristas-titulo"
            className="mt-12 flex flex-col gap-4 rounded-2xl bg-gradient-to-br from-brand-50 to-white p-6 ring-1 ring-brand-100 sm:flex-row sm:items-center"
          >
            <div className="min-w-0 flex-1">
              <h2 id="mayoristas-titulo" className="text-xl font-bold text-brand-900">
                ¿Eres cliente mayorista?
              </h2>
              <p className="mt-1 text-ink-muted">
                Inicia sesión para ver tus precios, tu crédito y el historial de tus pedidos.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <ButtonLink href="/login" icon={<LoginIcon className="size-4" />}>
                Iniciar sesión
              </ButtonLink>
              <ButtonLink href="/registro" variant="secondary">
                Crear cuenta
              </ButtonLink>
            </div>
          </section>
        )}
      </main>

      <footer className="mx-auto max-w-6xl px-3 pb-10 text-sm text-ink-muted sm:px-8">
        Catálogo en dólares y bolívares, siempre a la tasa del día.
      </footer>
    </div>
  );
}
