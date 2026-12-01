/**
 * Selección de organización para quien pertenece a varias. La elegida vive en una cookie
 * (`erpwb_org`), pero la cookie nunca es una autoridad: solo se usa si el usuario sigue siendo
 * miembro de esa organización; si no, se vuelve a la más antigua. RLS decide siempre qué se ve.
 */

export const ORG_COOKIE = "erpwb_org";
export const ORG_COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;

/** Elige la organización preferida si el usuario es miembro; si no, la primera (la más antigua). */
export function pickMembership<T extends { orgId: string }>(
  memberships: readonly T[],
  preferredOrgId: string | null | undefined,
): T | null {
  if (memberships.length === 0) return null;
  return memberships.find((m) => m.orgId === preferredOrgId) ?? memberships[0]!;
}

/** Páginas a las que se vuelve tras cambiar de organización (lista cerrada: nada de redirecciones abiertas). */
const RETURN_PATHS = ["/catalogo", "/pedidos", "/carrito", "/admin"] as const;

export function safeReturnPath(raw: string | null | undefined): string {
  return RETURN_PATHS.find((p) => p === raw) ?? "/catalogo";
}

/** Un id de organización es un UUID: se comprueba antes de usarlo en una consulta o una cookie. */
export const isOrgId = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
