"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { CloseIcon, SearchIcon, SpinnerIcon } from "../ui";

/** Espera tras la última tecla antes de buscar: una palabra escrita de corrido es una sola consulta. */
export const SEARCH_DELAY_MS = 350;

/**
 * Dirección con la búsqueda aplicada: conserva el resto de los filtros (categoría, solo disponibles), vuelve a la
 * página 1 y quita `q` si el texto queda vacío.
 */
export function searchUrl(pathname: string, current: URLSearchParams, text: string): string {
  const next = new URLSearchParams(current);
  const q = text.trim();
  if (q) next.set("q", q);
  else next.delete("q");
  next.delete("page");
  const query = next.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/**
 * Buscador que filtra MIENTRAS se escribe (sin Enter): espera un momento tras la última tecla y navega a la misma
 * pantalla con `?q=`. La página se vuelve a pedir al servidor, así que precios y existencias siguen saliendo de la
 * consulta con RLS. La lupa y Enter siguen funcionando (y sin JavaScript el formulario hace una búsqueda normal).
 */
export function LiveSearch({
  label,
  placeholder,
  maxLength = 80,
  hidden = {},
  className,
}: {
  /** Nombre accesible del campo. */
  label: string;
  placeholder: string;
  maxLength?: number;
  /** Filtros que el formulario sin JavaScript debe conservar (categoría, solo disponibles). */
  hidden?: Record<string, string>;
  className?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const urlText = searchParams.get("q") ?? "";
  const [value, setValue] = useState(urlText);
  const [pending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);
  const timer = useRef<number | undefined>(undefined);

  // Si la búsqueda cambia desde fuera (otro enlace, atrás del navegador) el campo la sigue, salvo que la persona
  // esté escribiendo: ahí el campo manda y no se le pisa lo que teclea.
  useEffect(() => {
    if (document.activeElement !== inputRef.current) setValue(urlText);
  }, [urlText]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  function search(text: string) {
    window.clearTimeout(timer.current);
    if (text.trim() === urlText.trim()) return; // nada nuevo que pedir
    startTransition(() => {
      router.replace(searchUrl(pathname, new URLSearchParams(searchParams.toString()), text), {
        scroll: false,
      });
    });
  }

  function onChange(text: string) {
    setValue(text);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => search(text), SEARCH_DELAY_MS);
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    search(value);
  }

  return (
    <form
      action={pathname}
      method="get"
      role="search"
      onSubmit={onSubmit}
      className={className}
      aria-busy={pending || undefined}
    >
      {Object.entries(hidden).map(([name, v]) => (
        <input key={name} type="hidden" name={name} value={v} />
      ))}
      <div className="relative">
        <input
          ref={inputRef}
          type="search"
          name="q"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          maxLength={maxLength}
          placeholder={placeholder}
          aria-label={label}
          autoComplete="off"
          enterKeyHint="search"
          className="store-search h-11 w-full rounded-full border border-slate-300 bg-white pr-20 pl-4 text-base text-ink shadow-inner placeholder:text-slate-500 focus:border-brand-700 focus:outline-2 focus:outline-offset-0 focus:outline-brand-700"
        />
        <div className="absolute inset-y-0 right-1 flex items-center gap-0.5">
          {value && (
            <button
              type="button"
              aria-label="Borrar la búsqueda"
              onClick={() => {
                setValue("");
                search("");
                inputRef.current?.focus();
              }}
              className="inline-flex size-8 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-brand-700"
            >
              <CloseIcon aria-hidden="true" className="size-4" />
            </button>
          )}
          <button
            type="submit"
            aria-label="Buscar"
            className="inline-flex size-9 items-center justify-center rounded-full bg-brand-700 text-white hover:bg-brand-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
          >
            {pending ? (
              <SpinnerIcon aria-hidden="true" className="size-4 animate-spin" />
            ) : (
              <SearchIcon aria-hidden="true" className="size-4" />
            )}
          </button>
        </div>
      </div>
    </form>
  );
}
