import Link from "next/link";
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
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">Entrar</h1>
        <p className="text-sm text-slate-600">Accede al catálogo de tu proveedor.</p>
      </div>
      {idleLogout && (
        <Alert tone="info" data-testid="idle-notice">
          Tu sesión se cerró por inactividad. Vuelve a entrar para continuar.
        </Alert>
      )}
      <LoginForm />
      <p className="text-sm">
        ¿Eres cliente y aún no tienes cuenta?{" "}
        <Link href="/registro" className="underline">
          Crear cuenta
        </Link>
      </p>
      {demo && (
        <section
          aria-label="Modo demo"
          className="rounded-lg border border-dashed border-slate-300 p-4"
        >
          <p className="mb-3 text-sm text-slate-600">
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
    </main>
  );
}
