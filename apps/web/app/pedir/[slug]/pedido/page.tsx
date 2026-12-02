import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { helpLink, parsePublicParams } from "../../../../lib/public-order";
import { fetchPublicCatalog } from "../../../../lib/public-store";
import { PublicCheckout } from "./checkout";

type Props = { params: Promise<{ slug: string }> };

export const metadata: Metadata = {
  title: "Mi pedido",
  robots: { index: false, follow: false },
};

export default async function PublicOrderPage({ params }: Props) {
  const { slug } = await params;
  // Una página de catálogo mínima basta para saber el nombre, la tasa y el teléfono de ayuda de la tienda.
  const catalog = await fetchPublicCatalog(slug, parsePublicParams({}), 1);
  if (!catalog) notFound();
  return (
    <main className="mx-auto max-w-3xl p-4 sm:p-8">
      <PublicCheckout
        slug={slug}
        storeName={catalog.store.name}
        help={helpLink(catalog.store.help_phone, catalog.store.name)}
      />
    </main>
  );
}
