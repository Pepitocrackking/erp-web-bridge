-- Fase 10 (tarea 10.1): precios escalonados por volumen.
--
-- Un tramo dice: «en esta lista, a partir de `min_quantity` unidades de este producto, el
-- precio unitario es `price_usd`». Los tramos pertenecen a una lista (los de una lista no
-- valen para otra). Las listas y los tramos los gestiona el panel; el agente solo sincroniza
-- el precio base (`products.price_usd`).
--
-- La asignación de lista a cliente ya existe (`b2b_customers.price_list_id`, con permiso de
-- UPDATE solo sobre esa columna para los administradores): no hace falta tocarla.

CREATE TABLE public.product_price_tiers (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        UUID NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  product_id    UUID NOT NULL,
  price_list_id UUID NOT NULL,
  -- Cantidad mínima (inclusive) desde la que aplica el tramo. Los productos admiten
  -- cantidades decimales (stock NUMERIC(12,2)), así que el umbral también.
  min_quantity  NUMERIC(12, 2) NOT NULL CHECK (min_quantity > 0),
  price_usd     NUMERIC(12, 2) NOT NULL CHECK (price_usd >= 0),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Un solo tramo por umbral: si no, el precio de esa cantidad sería ambiguo.
  UNIQUE (price_list_id, product_id, min_quantity),
  -- Las claves compuestas impiden apuntar a un producto o una lista de otro tenant.
  FOREIGN KEY (org_id, product_id) REFERENCES public.products (org_id, id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, price_list_id) REFERENCES public.price_lists (org_id, id) ON DELETE CASCADE
);

CREATE INDEX product_price_tiers_org_idx ON public.product_price_tiers (org_id);
-- El motor de precios busca los tramos de un producto dentro de una lista.
CREATE INDEX product_price_tiers_lookup_idx
  ON public.product_price_tiers (org_id, price_list_id, product_id, min_quantity);

CREATE TRIGGER product_price_tiers_set_updated_at BEFORE UPDATE ON public.product_price_tiers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- RLS: igual que product_prices. El personal ve todo; el comprador solo los tramos de su
-- lista; los administradores los gestionan.
-- ---------------------------------------------------------------------------
ALTER TABLE public.product_price_tiers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.product_price_tiers FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_price_tiers TO authenticated;

CREATE POLICY product_price_tiers_select ON public.product_price_tiers
  FOR SELECT TO authenticated
  USING (private.is_org_staff(org_id) OR price_list_id = private.member_price_list_id(org_id));
CREATE POLICY product_price_tiers_insert ON public.product_price_tiers
  FOR INSERT TO authenticated WITH CHECK (private.is_org_admin(org_id));
CREATE POLICY product_price_tiers_update ON public.product_price_tiers
  FOR UPDATE TO authenticated
  USING (private.is_org_admin(org_id)) WITH CHECK (private.is_org_admin(org_id));
CREATE POLICY product_price_tiers_delete ON public.product_price_tiers
  FOR DELETE TO authenticated USING (private.is_org_admin(org_id));
