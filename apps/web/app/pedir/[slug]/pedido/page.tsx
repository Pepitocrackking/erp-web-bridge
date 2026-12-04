import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CartButton, LoginLink, StoreHeader } from "../../../../components/store";
import { helpLink, parsePublicParams, publicCartScope } from "../../../../lib/public-order";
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
    <>
      <StoreHeader
        name={catalog.store.name}
        home={`/pedir/${slug}`}
        nameAs="p"
        actions={
          <>
            <CartButton
              scope={publicCartScope(slug)}
              href={`/pedir/${slug}/pedido`}
              label="Mi pedido"
            />
            <LoginLink />
          </>
        }
      />
      <main className="mx-auto max-w-3xl px-3 py-5 sm:px-8">
        <PublicCheckout
          slug={slug}
          storeName={catalog.store.name}
          help={helpLink(catalog.store.help_phone, catalog.store.name)}
        />
      </main>
    </>
  );
}
