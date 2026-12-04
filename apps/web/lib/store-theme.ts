import type { PublicStoreListItem } from "@erp-web-bridge/shared-types";

/**
 * Aspecto de cada tienda en la portada. No hay logos en la base: el icono es la inicial del nombre sobre un degradado
 * verde que sale del `slug`, así una tienda se ve siempre igual y las vecinas se distinguen.
 */
const TONES = [
  "from-brand-600 to-brand-800",
  "from-teal-600 to-brand-800",
  "from-green-600 to-green-800",
  "from-brand-700 to-teal-800",
  "from-green-700 to-brand-900",
] as const;

/** Degradado (clases de Tailwind) de una tienda; el mismo `slug` da siempre el mismo. */
export function storeTone(slug: string): string {
  let hash = 0;
  for (const ch of slug) hash = (hash * 31 + ch.charCodeAt(0)) % 9973;
  return TONES[hash % TONES.length]!;
}

/** Primera letra o número del nombre, en mayúscula; «T» si no hay ninguna. */
export function storeInitial(name: string): string {
  const match = name.match(/[\p{L}\p{N}]/u);
  return match ? match[0].toLocaleUpperCase("es") : "T";
}

/** «1 producto», «12 productos»: lo que cada tarjeta dice debajo del nombre. */
export function productCountLabel(count: number): string {
  if (count === 0) return "Sin productos todavía";
  return `${count} producto${count === 1 ? "" : "s"}`;
}

/** Minúsculas y sin tildes: para comparar lo que se escribe con el nombre de la tienda. */
function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es").trim();
}

/** Tiendas cuyo nombre contiene todas las palabras escritas (sin importar tildes ni mayúsculas). */
export function filterStores(stores: PublicStoreListItem[], query: string): PublicStoreListItem[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return stores;
  return stores.filter((s) => {
    const name = fold(s.name);
    return words.every((w) => name.includes(w));
  });
}

/** Desde cuántas tiendas la portada muestra el buscador (con pocas se ven todas de un vistazo). */
export const STORE_SEARCH_FROM = 7;
