import { cva } from "class-variance-authority";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "./cn";
import { AlertIcon, CheckIcon, ErrorIcon, InfoIcon } from "./icons";

export type AlertTone = "success" | "error" | "warning" | "info";

const alertVariants = cva("flex items-start gap-2 rounded border", {
  variants: {
    tone: {
      success: "border-brand-600/30 bg-brand-50 text-brand-800",
      error: "border-danger-600/30 bg-danger-50 text-danger-800",
      warning: "border-warn-900/20 bg-warn-50 text-warn-900",
      info: "border-info-900/20 bg-info-50 text-info-900",
    } satisfies Record<AlertTone, string>,
    size: { md: "p-3 text-sm", sm: "px-2 py-1 text-xs" },
  },
  defaultVariants: { tone: "info", size: "md" },
});

const ICONS = {
  success: CheckIcon,
  error: ErrorIcon,
  warning: AlertIcon,
  info: InfoIcon,
} satisfies Record<AlertTone, unknown>;

/** Los errores y avisos interrumpen al lector de pantalla (`alert`); lo demás espera (`status`). */
const ROLES = { success: "status", error: "alert", warning: "alert", info: "status" } as const;

export type AlertProps = Omit<ComponentProps<"div">, "role"> & {
  tone: AlertTone;
  size?: "md" | "sm";
  role?: "alert" | "status";
  children: ReactNode;
};

/**
 * Mensaje en línea con estilo (reemplaza a los `<p role="alert">` rojos sueltos). El icono es
 * decorativo: el tono se anuncia con el rol (`alert` o `status`) y el texto debe bastar por sí solo.
 * Para enlazarlo a un campo, dale un `id` y ponlo en el `aria-describedby` del campo.
 */
export function Alert({ tone, size, role, className, children, ...rest }: AlertProps) {
  const Icon = ICONS[tone];
  return (
    <div
      role={role ?? ROLES[tone]}
      data-tone={tone}
      className={cn(alertVariants({ tone, size }), className)}
      {...rest}
    >
      <Icon
        aria-hidden="true"
        className={size === "sm" ? "mt-px size-3.5 shrink-0" : "mt-0.5 size-4 shrink-0"}
      />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
