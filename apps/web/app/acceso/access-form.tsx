"use client";

import { Alert, Button, CheckIcon } from "../../components/ui";
import { useActionState } from "react";
import type { AccessFields } from "../../lib/access";
import type { FormState } from "../../lib/form-state";
import { requestAccess } from "./actions";

const initial: FormState<AccessFields> = { error: null };
const INPUT = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-base font-normal";

export function AccessForm({ empresa }: { empresa: string }) {
  const [state, action, pending] = useActionState(requestAccess, initial);
  // Tras un error, `state.fields` trae lo escrito: React 19 restablece el formulario a sus
  // valores por defecto al terminar la acción, así que los usamos como `defaultValue`.
  const fields = state.fields;
  return (
    <form action={action} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm font-medium">
        Código de la empresa
        <input
          name="empresa"
          defaultValue={fields?.empresa ?? empresa}
          aria-describedby={state.error ? "access-error" : undefined}
          required
          className={INPUT}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        RIF o cédula (como lo tiene tu proveedor)
        <input
          name="taxId"
          defaultValue={fields?.taxId}
          aria-describedby={state.error ? "access-error" : undefined}
          required
          className={INPUT}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Razón social (opcional)
        <input name="businessName" defaultValue={fields?.businessName} className={INPUT} />
      </label>
      <fieldset className="flex flex-col gap-2 rounded border border-slate-200 p-3">
        <legend className="px-1 text-sm font-medium">Avisos por WhatsApp (opcional)</legend>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Tu teléfono (con código de país)
          <input
            name="whatsappPhone"
            defaultValue={fields?.whatsappPhone}
            aria-describedby={state.error ? "access-error" : undefined}
            placeholder="+58 414 1234567"
            className={INPUT}
          />
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            name="whatsappConsent"
            defaultChecked={fields?.whatsappConsent}
            className="mt-1"
          />
          <span>
            Acepto que me escriban a ese número por WhatsApp para avisarme del estado de mis
            pedidos.
          </span>
        </label>
      </fieldset>
      {state.error && (
        <Alert tone="error" id="access-error">
          {state.error}
        </Alert>
      )}
      <Button type="submit" loading={pending} icon={<CheckIcon className="size-4" />}>
        {pending ? "Enviando…" : "Solicitar acceso"}
      </Button>
    </form>
  );
}
