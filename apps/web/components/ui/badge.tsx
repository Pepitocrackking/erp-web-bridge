import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "./cn";

/**
 * Etiqueta pequeña de estado (existencias, estado de un pedido). El color nunca es lo único que informa:
 * el texto de la etiqueta dice lo mismo.
 */
export const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-full font-medium whitespace-nowrap",
  {
    variants: {
      size: {
        sm: "px-2.5 py-0.5 text-xs",
        md: "px-3 py-1 text-sm",
      },
      tone: {
        neutral: "bg-slate-200 text-slate-800",
        success: "bg-brand-100 text-brand-900",
        warning: "bg-warn-50 text-warn-900 ring-1 ring-inset ring-amber-300",
        info: "bg-info-50 text-info-900",
        danger: "bg-danger-50 text-danger-800",
      },
    },
    defaultVariants: { tone: "neutral", size: "sm" },
  },
);

export type BadgeProps = ComponentProps<"span"> & VariantProps<typeof badgeVariants>;

export function Badge({ tone, size, className, ...rest }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone, size }), className)} {...rest} />;
}

/** Bloque gris que pulsa mientras llega el contenido: es decorativo, quien lo usa anuncia la carga aparte. */
export function Skeleton({ className, ...rest }: ComponentProps<"div">) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded bg-slate-200", className)}
      {...rest}
    />
  );
}
