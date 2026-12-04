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
    <div
      className="relative min-h-screen overflow-hidden bg-canvas"
      style={{ backgroundImage: PAGE_BACKGROUND, backgroundSize: PAGE_BACKGROUND_SIZE }}
    >
      <Bubbles />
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
        className="relative z-10 overflow-hidden bg-gradient-to-br from-brand-900 via-brand-800 to-teal-700 text-white"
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

      <main className="relative z-10 mx-auto max-w-6xl px-3 py-8 sm:px-8">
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
      </main>

      <footer className="relative z-10 mx-auto max-w-6xl px-3 pb-10 text-sm text-ink-muted sm:px-8">
        Catálogo en dólares y bolívares, siempre a la tasa del día.
      </footer>
    </div>
  );
}

/**
 * Fondo de la página, pintado UNA vez con el propio fondo del contenedor (sin capas extra): puntos finos y dos manchas verdes
 * muy suaves. Es solo adorno y de contraste bajo, para no cansar la vista ni quitar lectura.
 */
const PAGE_BACKGROUND = [
  "radial-gradient(circle, rgb(5 150 105 / 0.12) 1.5px, transparent 1.6px)",
  "radial-gradient(ellipse 38% 24% at 4% 62%, rgb(167 243 208 / 0.55), transparent)",
  "radial-gradient(ellipse 40% 26% at 98% 48%, rgb(153 246 228 / 0.5), transparent)",
].join(", ");
const PAGE_BACKGROUND_SIZE = "26px 26px, 100% 100%, 100% 100%";

/**
 * Pelotitas verdes que suben y bajan despacio sobre el fondo. Son pocas y pequeñas (capas baratas), sin texto, ocultas a
 * los lectores de pantalla y sin eventos; empiezan a moverse unos segundos después de cargar para no competir con la
 * hidratación, y con «reducir movimiento» se quedan quietas.
 */
function Bubbles() {
  const bubbles = [
    "top-[24rem] left-[6%] size-6",
    "top-[28rem] right-[8%] size-10",
    "top-[36rem] left-[14%] size-12",
    "top-[40rem] right-[18%] size-5",
    "top-[46rem] left-[48%] size-8",
    "top-[22rem] right-[34%] size-4",
  ];
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0">
      {bubbles.map((cls, i) => (
        <span
          key={cls}
          style={{ animationDelay: `${4 + i * 0.9}s`, animationDuration: `${7 + (i % 3)}s` }}
          className={`store-float absolute rounded-full bg-gradient-to-br from-brand-100 to-teal-100 ring-1 ring-brand-600/15 ${cls}`}
        />
      ))}
    </div>
  );
}
