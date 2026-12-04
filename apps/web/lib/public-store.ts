import { isIP } from "node:net";
import { headers } from "next/headers";
import {
  publicCatalogSchema,
  publicStoreListSchema,
  type PublicCatalog,
  type PublicStoreListItem,
} from "@erp-web-bridge/shared-types";
import { apiUrl } from "./api-url";
import { catalogQuery, PUBLIC_PAGE_SIZE, type PublicParams } from "./public-order";

/**
 * Cabeceras para que el límite por IP de la API cuente por VISITANTE y no por este servidor: la IP de quien visita y el
 * secreto compartido `WEB_FORWARD_SECRET` (el mismo valor en la API). Sin secreto configurado no se manda nada.
 */
export async function forwardHeaders(): Promise<Record<string, string>> {
  const secret = process.env.WEB_FORWARD_SECRET?.trim();
  if (!secret) return {};
  const h = await headers();
  const ip = (h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "").trim();
  return isIP(ip) ? { "x-web-secret": secret, "x-client-ip": ip } : {};
}

/** Catálogo público de una tienda; `null` si no existe o no acepta pedidos por la web. */
export async function fetchPublicCatalog(
  slug: string,
  params: PublicParams,
  limit = PUBLIC_PAGE_SIZE,
): Promise<PublicCatalog | null> {
  const response = await fetch(
    `${apiUrl()}/v1/public/orgs/${encodeURIComponent(slug)}/catalog?${catalogQuery(params, limit)}`,
    { cache: "no-store", headers: await forwardHeaders() },
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Catálogo público: ${response.status}`);
  return publicCatalogSchema.parse(await response.json());
}

/** Tiendas con pedidos sin cuenta para la portada; `null` si la API no respondió (la portada lo dice, sin romperse). */
export async function fetchPublicStores(): Promise<PublicStoreListItem[] | null> {
  try {
    const response = await fetch(`${apiUrl()}/v1/public/stores`, {
      cache: "no-store",
      headers: await forwardHeaders(),
    });
    if (!response.ok) return null;
    return publicStoreListSchema.parse(await response.json()).stores;
  } catch {
    return null;
  }
}
