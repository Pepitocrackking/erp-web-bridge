"use client";

import { Alert, Button, LoginIcon } from "../../components/ui";
import { useActionState } from "react";
import { signIn, type LoginState } from "./actions";

const initial: LoginState = { error: null };

export function LoginForm() {
  const [state, action, pending] = useActionState(signIn, initial);
  return (
    <form action={action} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm font-medium">
        Correo
        <input
          name="email"
          type="email"
          autoComplete="email"
          aria-describedby={state.error ? "login-error" : undefined}
          required
          className="rounded border border-slate-300 px-3 py-2 text-base font-normal"
        />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Contraseña
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          aria-describedby={state.error ? "login-error" : undefined}
          required
          className="rounded border border-slate-300 px-3 py-2 text-base font-normal"
        />
      </label>
      {state.error && (
        <Alert tone="error" id="login-error">
          {state.error}
        </Alert>
      )}
      <Button type="submit" loading={pending} icon={<LoginIcon className="size-4" />}>
        {pending ? "Entrando…" : "Entrar"}
      </Button>
    </form>
  );
}
