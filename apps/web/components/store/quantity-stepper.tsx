"use client";

import { cn } from "../ui";

/** Cantidad con botones de menos y más. El campo sigue siendo un número que se puede escribir (y lo valida quien lo usa). */
export function QuantityStepper({
  value,
  onChange,
  name,
  disabled,
  inputMode = "numeric",
  className,
}: {
  value: string;
  onChange: (next: string) => void;
  /** Nombre del producto: forma el nombre accesible de los tres controles. */
  name: string;
  disabled?: boolean;
  inputMode?: "numeric" | "decimal";
  className?: string;
}) {
  const step = (delta: number) => {
    const current = Number.parseInt(value, 10);
    onChange(String(Math.max(1, (Number.isFinite(current) ? current : 0) + delta)));
  };
  const button =
    "inline-flex size-9 shrink-0 items-center justify-center text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-700 disabled:cursor-not-allowed disabled:opacity-40";
  return (
    <div
      className={cn(
        "inline-flex items-center overflow-hidden rounded-lg border border-slate-300 bg-white",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => step(-1)}
        disabled={disabled}
        aria-label={`Menos unidades de ${name}`}
        className={button}
      >
        <span aria-hidden="true" className="text-lg leading-none">
          −
        </span>
      </button>
      <input
        type="number"
        inputMode={inputMode}
        min={1}
        step={1}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={`Cantidad de ${name}`}
        disabled={disabled}
        className="h-9 w-12 [appearance:textfield] border-x border-slate-200 text-center text-sm font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-700 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <button
        type="button"
        onClick={() => step(1)}
        disabled={disabled}
        aria-label={`Más unidades de ${name}`}
        className={button}
      >
        <span aria-hidden="true" className="text-lg leading-none">
          +
        </span>
      </button>
    </div>
  );
}
