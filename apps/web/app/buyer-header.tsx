import type { ReactNode } from "react";
import { AccountMenu, CartButton, StoreHeader, type AccountLink } from "../components/store";
import { cartScope } from "../lib/cart";
import type { Membership } from "../lib/catalog";
import { OrgSwitcher } from "./org-switcher";
import { SignOutButton } from "./sign-out-button";

/**
 * Cabecera de las pantallas de la persona con sesión (catálogo, carrito, mis pedidos, avisos): el nombre de su
 * empresa, el carrito (solo compradores) y el menú de cuenta con sus enlaces, el cambio de empresa y «Salir».
 */
export function BuyerHeader({
  userId,
  membership,
  memberships,
  returnTo,
  menu,
  search,
  nameAs,
}: {
  userId: string;
  membership: Pick<Membership, "orgId" | "orgName" | "role">;
  memberships: Pick<Membership, "orgId" | "orgName">[];
  returnTo: "/catalogo" | "/pedidos" | "/carrito" | "/admin";
  /** Hamburguesa con categorías (solo el catálogo). */
  menu?: ReactNode;
  /** Buscador (solo el catálogo). */
  search?: ReactNode;
  nameAs?: "h1" | "p";
}) {
  const buyer = membership.role === "customer";
  const links: AccountLink[] = [{ label: "Catálogo", href: "/catalogo", icon: "store" }];
  if (buyer) {
    links.push({ label: "Mis pedidos", href: "/pedidos", icon: "orders" });
    links.push({ label: "Avisos por WhatsApp", href: "/cuenta/notificaciones", icon: "bell" });
  } else {
    links.push({ label: "Panel", href: "/admin", icon: "panel" });
  }
  if (membership.role === "owner" || membership.role === "admin") {
    links.push({ label: "Solicitudes de acceso", href: "/admin/solicitudes", icon: "requests" });
  }
  return (
    <StoreHeader
      name={membership.orgName}
      home="/catalogo"
      menu={menu}
      search={search}
      nameAs={nameAs}
      actions={
        <>
          {buyer && <CartButton scope={cartScope(userId, membership.orgId)} href="/carrito" />}
          <AccountMenu links={links}>
            <OrgSwitcher
              memberships={memberships}
              currentOrgId={membership.orgId}
              returnTo={returnTo}
            />
            <SignOutButton />
          </AccountMenu>
        </>
      }
    />
  );
}
