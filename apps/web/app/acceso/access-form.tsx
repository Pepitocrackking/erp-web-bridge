"use client";

import { useActionState } from "react";
import type { FormState } from "../../lib/form-state";
import { requestAccess } from "./actions";

const initial: FormState = { error: null };
const INPUT = "rounded border border-slate-300 px-3 py-2 text-base font-normal";

export function AccessForm({ empresa }: { empresa: string }) {
  const [state, action, pending] = useActionState(requestAccess, initial);
  return (
    <form action={action} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm font-medium">
        Código de la empresa
        <input name="empresa" defaultValue={empresa} required className={INPUT} />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        RIF o cédula (como lo tiene tu proveedor)
        <input name="taxId" required className={INPUT} />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Razón social (opcional)
        <input name="businessName" className={INPUT} />
      </label>
      <fieldset className="flex flex-col gap-2 rounded border border-slate-200 p-3">
        <legend className="px-1 text-sm font-medium">Avisos por WhatsApp (opcional)</legend>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Tu teléfono (con código de país)
          <input name="whatsappPhone" placeholder="+58 414 1234567" className={INPUT} />
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="whatsappConsent" className="mt-1" />
          <span>
            Acepto que me escriban a ese número por WhatsApp para avisarme del estado de mis
            pedidos.
          </span>
        </label>
      </fieldset>
      {state.error && (
        <p role="alert" className="text-sm text-red-700">
          {state.error}
        </p>
      )}
      <button
        type="submit"
        disabled={pending}
        className="rounded bg-emerald-700 px-4 py-2 font-medium text-white hover:bg-emerald-800 disabled:opacity-60"
      >
        {pending ? "Enviando…" : "Solicitar acceso"}
      </button>
    </form>
  );
}
