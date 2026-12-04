import { ButtonLink, LoginIcon } from "../ui";

/**
 * «Iniciar sesión» de la esquina superior derecha de la tienda pública: para el mayorista que sí tiene cuenta. El
 * cliente natural no lo necesita (pide sin cuenta). En un teléfono queda solo el icono, con su nombre para lectores.
 */
export function LoginLink() {
  return (
    <ButtonLink
      href="/login"
      variant="ghost"
      size="sm"
      icon={<LoginIcon className="size-5 text-brand-700" />}
      className="h-11 rounded-full px-3"
      data-testid="login-link"
    >
      <span className="sr-only md:not-sr-only">Iniciar sesión</span>
    </ButtonLink>
  );
}
