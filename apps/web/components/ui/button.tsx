import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";

/**
 * Estilos de botón. Un enlace con aspecto de botón y un `<button>` comparten las mismas clases
 * (`buttonVariants`) para verse idénticos. Colores: tokens `brand-*` y `danger-*` de globals.css.
 */
export const buttonVariants = cva(
  [
    "inline-flex items-center justify-center gap-2 rounded font-medium whitespace-nowrap",
    "transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-700",
    "disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
  ],
  {
    variants: {
      variant: {
        primary: "bg-brand-700 text-white hover:bg-brand-800",
        /** «Comprar»: la acción que cierra una compra. Más contundente que `primary`. */
        buy: "bg-brand-800 text-white shadow-sm hover:bg-brand-900",
        secondary: "border border-brand-700 bg-white text-brand-800 hover:bg-brand-50",
        danger: "bg-danger-700 text-white hover:bg-danger-800 focus-visible:outline-danger-700",
        /** Aspecto de enlace: para la navegación y las acciones discretas. */
        ghost: "text-ink hover:bg-slate-100 hover:underline",
        /** Como `ghost`, para acciones destructivas discretas (quitar, vaciar). */
        ghostDanger: "text-danger-700 hover:bg-danger-50 hover:underline",
      },
      size: {
        sm: "px-3 py-1 text-sm",
        md: "px-4 py-2 text-base",
        lg: "px-6 py-3 text-lg",
        /** Solo icono: exige `aria-label` (lo comprueba el tipo de `Button`). */
        icon: "size-9 p-0",
      },
      fullWidth: { true: "w-full", false: "" },
    },
    defaultVariants: { variant: "primary", size: "md", fullWidth: false },
  },
);

type Variants = VariantProps<typeof buttonVariants>;

/** Un botón de solo icono no tiene texto: sin `aria-label` un lector de pantalla no lo nombra. */
type Labelling =
  | { size?: Exclude<Variants["size"], "icon">; "aria-label"?: string }
  | { size: "icon"; "aria-label": string };

type ButtonOwnProps = Omit<Variants, "size"> & {
  /** Icono a la izquierda del texto (decorativo: el texto o el `aria-label` nombran el botón). */
  icon?: ReactNode;
  /** Muestra el indicador de carga y deshabilita el botón. */
  loading?: boolean;
};

export type ButtonProps = Omit<ComponentProps<"button">, "size"> & ButtonOwnProps & Labelling;

export function Button({
  variant,
  size,
  fullWidth,
  icon,
  loading = false,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(buttonVariants({ variant, size, fullWidth }), className)}
      {...rest}
    >
      {loading ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

export type ButtonLinkProps = Omit<ComponentProps<typeof Link>, "size"> &
  Omit<ButtonOwnProps, "loading"> &
  Labelling;

/** Enlace de Next con aspecto de botón (navegar, no ejecutar una acción). */
export function ButtonLink({
  variant = "ghost",
  size,
  fullWidth,
  icon,
  className,
  children,
  ...rest
}: ButtonLinkProps) {
  return (
    <Link className={cn(buttonVariants({ variant, size, fullWidth }), className)} {...rest}>
      {icon}
      {children}
    </Link>
  );
}
