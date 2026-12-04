import Link from "next/link";
import { AuthShell } from "../../components/store";
import { Alert, Button, UserIcon } from "../../components/ui";
import { isDemoMode } from "../../lib/demo";
import { signInDemo } from "./actions";
import { LoginForm } from "./login-form";

export const metadata = { title: "Entrar · ERP Web Bridge" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const demo = isDemoMode();
  const params = await searchParams;
  const demoFailed = params.demo === "error";
  const idleLogout = params.motivo === "inactividad";
  return (
    <AuthShell
      title="Entrar"
      subtitle="Accede al catálogo de tu proveedor."
      footer={
        <>
          <p className="text-center text-sm">
            ¿Eres cliente y aún no tienes cuenta?{" "}
            <Link href="/registro" className="font-medium text-brand-800 underline">
              Crear cuenta
            </Link>
          </p>
          {demo && (
            <section
              aria-label="Modo demo"
              className="rounded-2xl border border-dashed border-slate-300 bg-white/60 p-4"
            >
              <p className="mb-3 text-sm text-ink-muted">
                ¿Solo quieres ver cómo funciona? Entra sin registrarte a un panel de ejemplo.
              </p>
              <form action={signInDemo}>
                <Button
                  type="submit"
                  variant="secondary"
                  fullWidth
                  icon={<UserIcon className="size-4" />}
                >
                  Entrar como Administrador Demo
                </Button>
              </form>
              {demoFailed && (
                <Alert tone="error" className="mt-3">
                  No se pudo entrar al modo demo. Inténtalo de nuevo.
                </Alert>
              )}
            </section>
          )}
        </>
      }
    >
      {idleLogout && (
        <Alert tone="info" data-testid="idle-notice" className="mb-4">
          Tu sesión se cerró por inactividad. Vuelve a entrar para continuar.
        </Alert>
      )}
      <LoginForm />
    </AuthShell>
  );
}
