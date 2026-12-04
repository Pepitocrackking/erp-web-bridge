"use client";

import { useActionState, useEffect, useRef } from "react";
import { Alert, Button, LoginIcon, cn } from "../../components/ui";
import { signIn, type LoginState } from "./actions";

const initial: LoginState = { error: null };
const INPUT = "rounded-lg border bg-white px-3 py-2 text-base font-normal";

export function LoginForm() {
  const [state, action, pending] = useActionState(signIn, initial);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  // Tras un error el foco vuelve al campo que hay que corregir: la contraseña (React 19 la vacía)
  // o el correo si faltaba. El correo escrito se conserva con `defaultValue`.
  useEffect(() => {
    if (!state.error) return;
    (state.focus === "email" ? emailRef : passwordRef).current?.focus();
  }, [state]);

  const describedBy = state.error ? "login-error" : undefined;
  const fieldClass = (invalid: boolean | undefined) =>
    cn(INPUT, invalid ? "border-danger-600 ring-1 ring-danger-600" : "border-slate-300");

  return (
    <form action={action} className="flex flex-col gap-4">
      <label className="flex flex-col gap-1 text-sm font-medium">
        Correo
        <input
          ref={emailRef}
          name="email"
          type="email"
          autoComplete="email"
          defaultValue={state.fields?.email}
          aria-describedby={describedBy}
          aria-invalid={state.invalid || undefined}
          required
          className={fieldClass(state.invalid)}
        />
      </label>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Contraseña
        <input
          ref={passwordRef}
          name="password"
          type="password"
          autoComplete="current-password"
          aria-describedby={describedBy}
          aria-invalid={state.invalid || undefined}
          required
          className={fieldClass(state.invalid)}
        />
      </label>
      {state.error && (
        <Alert tone="error" id="login-error" data-code={state.code}>
          {state.error}
        </Alert>
      )}
      <Button type="submit" loading={pending} icon={<LoginIcon className="size-4" />}>
        {pending ? "Entrando…" : "Entrar"}
      </Button>
    </form>
  );
}
