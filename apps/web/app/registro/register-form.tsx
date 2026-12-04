"use client";

import { Alert, Button, UserIcon } from "../../components/ui";
import { useActionState } from "react";
import type { FormState } from "../../lib/form-state";
import { register } from "./actions";

const initial: FormState = { error: null, info: null };
const INPUT = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-base font-normal";

export function RegisterForm({ empresa }: { empresa: string }) {
  const [state, action, pending] = useActionState(register, initial);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="empresa" value={empresa} />
      <label className="flex flex-col gap-1 text-sm font-medium">
        Correo
        <input
          name="email"
          type="email"
          autoComplete="email"
          aria-describedby={state.error ? "register-error" : undefined}
          required
          className={INPUT}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Contraseña (mínimo 8 caracteres)
        <input
          name="password"
          type="password"
          autoComplete="new-password"
          aria-describedby={state.error ? "register-error" : undefined}
          minLength={8}
          required
          className={INPUT}
        />
      </label>
      {state.error && (
        <Alert tone="error" id="register-error">
          {state.error}
        </Alert>
      )}
      {state.info && <Alert tone="success">{state.info}</Alert>}
      <Button type="submit" loading={pending} icon={<UserIcon className="size-4" />}>
        {pending ? "Creando cuenta…" : "Crear cuenta"}
      </Button>
    </form>
  );
}
