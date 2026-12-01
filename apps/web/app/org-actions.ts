"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { fetchMemberships } from "../lib/catalog";
import { ORG_COOKIE, ORG_COOKIE_MAX_AGE_S, isOrgId, safeReturnPath } from "../lib/org-selection";
import { createClient } from "../lib/supabase/server";

/**
 * Cambia la organización con la que trabaja quien pertenece a varias. Solo se acepta una de las
 * suyas (se comprueba contra sus membresías, no contra lo que mande el navegador).
 */
export async function selectOrganization(formData: FormData): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const orgId = String(formData.get("orgId") ?? "");
  const back = safeReturnPath(String(formData.get("returnTo") ?? ""));
  if (isOrgId(orgId)) {
    const memberships = await fetchMemberships(supabase, user.id);
    if (memberships.some((m) => m.orgId === orgId)) {
      (await cookies()).set(ORG_COOKIE, orgId, {
        path: "/",
        maxAge: ORG_COOKIE_MAX_AGE_S,
        sameSite: "lax",
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
      });
    }
  }
  redirect(back);
}
