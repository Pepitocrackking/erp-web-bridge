"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  BellIcon,
  ChevronDownIcon,
  OrdersIcon,
  PanelIcon,
  RequestsIcon,
  StoreIcon,
  UserIcon,
  cn,
} from "../ui";

/** Los iconos viajan por nombre: una página de servidor no puede pasar un componente a uno de cliente. */
const ICONS = {
  store: StoreIcon,
  orders: OrdersIcon,
  bell: BellIcon,
  panel: PanelIcon,
  requests: RequestsIcon,
} as const;
export type AccountIcon = keyof typeof ICONS;

export interface AccountLink {
  label: string;
  href: string;
  icon?: AccountIcon;
}

/**
 * Menú de la cuenta (esquina superior derecha): los enlaces de la persona (Mis pedidos, Avisos, Panel…) y, debajo,
 * lo que pase `children` (cambiar de empresa, Salir). Es un menú desplegable simple: el botón anuncia si está abierto,
 * Esc lo cierra devolviendo el foco al botón, y un clic fuera o elegir un enlace también lo cierran.
 */
export function AccountMenu({
  links,
  children,
  label = "Mi cuenta",
}: {
  links: AccountLink[];
  children?: ReactNode;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={label}
        data-testid="account-button"
        className="inline-flex h-11 items-center gap-1 rounded-full border border-slate-300 bg-white px-3 text-ink hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700"
      >
        <UserIcon aria-hidden="true" className="size-5" />
        <ChevronDownIcon
          aria-hidden="true"
          className={cn("size-4 transition-transform", open && "rotate-180")}
        />
      </button>
      {open && (
        <div
          id={panelId}
          data-testid="account-panel"
          className="absolute right-0 z-40 mt-2 flex w-64 max-w-[calc(100vw-2rem)] flex-col gap-1 rounded-xl border border-slate-200 bg-white p-2 shadow-xl"
        >
          {links.length > 0 && (
            <ul className="flex flex-col gap-0.5">
              {links.map(({ href, label: text, icon }) => {
                const Icon = icon ? ICONS[icon] : null;
                return (
                  <li key={href}>
                    <Link
                      href={href}
                      onClick={() => setOpen(false)}
                      className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-base text-ink hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-brand-700"
                    >
                      {Icon && <Icon aria-hidden="true" className="size-5 text-brand-700" />}
                      {text}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {children && (
            <div
              className={cn(
                "flex flex-col gap-2 px-1 py-1",
                links.length > 0 && "border-t border-slate-200 pt-2",
              )}
            >
              {children}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
