-- Fase 22.1: pedidos públicos (sin cuenta, por cédula o RIF).
--
-- Una persona sin cuenta arma un pedido en `/pedir/<slug>` y se identifica por su cédula o RIF. La tienda decide si lo
-- permite (apagado por defecto) y a qué cliente genérico del ERP («CONSUMIDOR FINAL») van los pedidos de quien no es
-- cliente. Si la cédula ya es de un cliente activo del ERP, el pedido va a ese cliente; el precio, sin embargo, es
-- siempre el de la lista del cliente genérico (el precio de un cliente no se revela con solo saber su cédula).
--
-- Nada de esto se escribe desde el navegador: lo hace la API (rol `erp_api`). El personal lee los ajustes y el
-- administrador los gestiona (como `whatsapp_settings`).

CREATE TABLE public.public_order_settings (
  org_id      UUID PRIMARY KEY REFERENCES public.organizations (id) ON DELETE CASCADE,
  -- Apagado por defecto: una tienda no recibe pedidos del público hasta que su administrador lo decide.
  enabled     BOOLEAN NOT NULL DEFAULT false,
  -- Cliente genérico del ERP al que van los pedidos de quien no es cliente. Sin él no se puede activar.
  customer_id UUID,
  -- Teléfono de la tienda para el botón «¿Necesitas ayuda?» (wa.me), en formato internacional.
  help_phone  TEXT CHECK (help_phone IS NULL OR help_phone ~ '^\+[1-9][0-9]{7,14}$'),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, customer_id) REFERENCES public.b2b_customers (org_id, id)
    ON DELETE SET NULL (customer_id),
  CHECK (NOT enabled OR customer_id IS NOT NULL)
);

CREATE TRIGGER public_order_settings_set_updated_at BEFORE UPDATE ON public.public_order_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.public_order_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.public_order_settings FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.public_order_settings TO authenticated;
CREATE POLICY public_order_settings_select ON public.public_order_settings
  FOR SELECT TO authenticated USING (private.is_org_staff(org_id));
CREATE POLICY public_order_settings_insert ON public.public_order_settings
  FOR INSERT TO authenticated WITH CHECK (private.is_org_admin(org_id));
CREATE POLICY public_order_settings_update ON public.public_order_settings
  FOR UPDATE TO authenticated USING (private.is_org_admin(org_id)) WITH CHECK (private.is_org_admin(org_id));

-- Pedidos: un canal nuevo y la cédula o RIF (normalizada: letra + dígitos) de quien lo pidió. Al cliente genérico se le
-- distingue por el nombre, la cédula y el teléfono del pedido; no se escribe nada en las tablas maestras del ERP.
ALTER TABLE public.web_orders DROP CONSTRAINT web_orders_channel_check;
ALTER TABLE public.web_orders
  ADD CONSTRAINT web_orders_channel_check CHECK (channel IN ('web', 'whatsapp', 'web_public')),
  ADD COLUMN contact_document TEXT CHECK (contact_document IS NULL OR contact_document ~ '^[VEJGPC][0-9]{5,9}$');

-- La API (rol `erp_api`) lee los ajustes para saber si la tienda acepta pedidos públicos y a quién atarlos.
GRANT SELECT ON public.public_order_settings TO erp_api;
