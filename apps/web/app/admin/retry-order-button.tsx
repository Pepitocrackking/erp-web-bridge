"use client";

import { useActionState } from "react";
import type { FormState } from "../../lib/form-state";
import { Alert, Button } from "../../components/ui";
import { retryOrder } from "./actions";

const initial: FormState = { error: null, info: null };

/** Botón «Reintentar» de un pedido en error. El nuevo estado llega al panel por Realtime. */
export function RetryOrderButton({ orderId }: { orderId: string }) {
  const [state, action, pending] = useActionState(retryOrder, initial);
  return (
    <form action={action} className="mt-1 flex flex-wrap items-center gap-2">
      <input type="hidden" name="orderId" value={orderId} />
      <Button type="submit" variant="secondary" size="sm" loading={pending}>
        {pending ? "Reintentando…" : "Reintentar"}
      </Button>
      {state.error && (
        <Alert tone="error" size="sm">
          {state.error}
        </Alert>
      )}
      {state.info && (
        <Alert tone="success" size="sm">
          {state.info}
        </Alert>
      )}
    </form>
  );
}
