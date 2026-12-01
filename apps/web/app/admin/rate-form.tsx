"use client";

import { useActionState } from "react";
import { Alert, Button } from "../../components/ui";
import type { FormState } from "../../lib/form-state";
import { setExchangeRate } from "./actions";

const initial: FormState = { error: null, info: null };

export function RateForm({ currentRate }: { currentRate: number }) {
  const [state, action, pending] = useActionState(setExchangeRate, initial);
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <label className="flex flex-col gap-1 text-sm font-medium">
        Nueva tasa (Bs por USD)
        <input
          name="rate"
          inputMode="decimal"
          defaultValue={String(currentRate).replace(".", ",")}
          required
          className="w-36 rounded border border-slate-300 px-3 py-2 font-normal"
        />
      </label>
      <Button type="submit" loading={pending}>
        {pending ? "Guardando…" : "Fijar tasa"}
      </Button>
      {state.error && (
        <Alert tone="error" className="w-full">
          {state.error}
        </Alert>
      )}
      {state.info && (
        <Alert tone="success" className="w-full">
          {state.info}
        </Alert>
      )}
    </form>
  );
}
