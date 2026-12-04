import Link from "next/link";
import { AuthShell } from "../../components/store";
import { RegisterForm } from "./register-form";

export const metadata = { title: "Crear cuenta · ERP Web Bridge" };

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await searchParams).empresa;
  const empresa = (Array.isArray(raw) ? raw[0] : raw) ?? "";
  return (
    <AuthShell
      title="Crear cuenta"
      subtitle="Después de crearla, pedirás acceso a tu proveedor y él deberá aprobarlo."
      footer={
        <p className="text-center text-sm">
          ¿Ya tienes cuenta?{" "}
          <Link href="/login" className="font-medium text-brand-800 underline">
            Entrar
          </Link>
        </p>
      }
    >
      <RegisterForm empresa={empresa.slice(0, 60)} />
    </AuthShell>
  );
}
