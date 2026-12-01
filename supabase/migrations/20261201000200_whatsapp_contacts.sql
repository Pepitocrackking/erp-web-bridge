-- Fase 18.2: quién escribe al bot (teléfono -> cliente) y consumidor final.
--
-- Un teléfono que escribe al número de WhatsApp de una tienda es, por orden:
--   1. Un COMPRADOR B2B: su teléfono está en `notification_recipients` (kind = 'customer', con consentimiento y sin
--      revocar). Pide con su lista de precios y su crédito, como en la web.
--   2. Un CONSUMIDOR FINAL: se dio de alta por el propio chat (`whatsapp_consumers`). Solo si la tienda lo permite.
--      Sus pedidos van a un cliente genérico del ERP (p. ej. «CONSUMIDOR FINAL»), SIN crédito: es una reserva y paga
--      en la tienda al retirarla. Escribir primero permite CONTESTARLE (ventana de 24 h), pero no da consentimiento
--      para avisos proactivos: no entra en `notification_recipients`.
--   3. Un DESCONOCIDO: respuesta fija con el enlace de registro (o el alta de consumidor si la tienda lo permite).
--
-- Nada de esto se escribe desde el navegador: lo hace la API (conecta como `postgres`). El personal solo lee, y el
-- administrador ajusta `whatsapp_settings`.

CREATE TABLE public.whatsapp_settings (
  org_id               UUID PRIMARY KEY REFERENCES public.organizations (id) ON DELETE CASCADE,
  -- Apagado por defecto: una tienda no vende a público general hasta que su administrador lo decide.
  allow_consumers      BOOLEAN NOT NULL DEFAULT false,
  -- Cliente genérico del ERP al que van los pedidos de consumidores finales (llega por la sincronización de clientes).
  consumer_customer_id UUID,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (org_id, consumer_customer_id) REFERENCES public.b2b_customers (org_id, id)
    ON DELETE SET NULL (consumer_customer_id)
);

CREATE TRIGGER whatsapp_settings_set_updated_at BEFORE UPDATE ON public.whatsapp_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.whatsapp_consumers (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       UUID NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  phone        TEXT NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  display_name TEXT NOT NULL CHECK (length(btrim(display_name)) BETWEEN 2 AND 60),
  -- El cliente genérico con el que se le factura (el de `whatsapp_settings.consumer_customer_id` al darse de alta).
  customer_id  UUID NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Un teléfono es una sola persona por tienda: darse de alta dos veces no crea otra fila.
  UNIQUE (org_id, phone),
  FOREIGN KEY (org_id, customer_id) REFERENCES public.b2b_customers (org_id, id) ON DELETE CASCADE
);
CREATE INDEX whatsapp_consumers_customer_idx ON public.whatsapp_consumers (org_id, customer_id);

ALTER TABLE public.whatsapp_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_consumers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_settings, public.whatsapp_consumers FROM anon, authenticated;

-- Ajustes: el personal los ve y el administrador los gestiona (como los de notificaciones).
GRANT SELECT, INSERT, UPDATE ON public.whatsapp_settings TO authenticated;
CREATE POLICY whatsapp_settings_select ON public.whatsapp_settings
  FOR SELECT TO authenticated USING (private.is_org_staff(org_id));
CREATE POLICY whatsapp_settings_insert ON public.whatsapp_settings
  FOR INSERT TO authenticated WITH CHECK (private.is_org_admin(org_id));
CREATE POLICY whatsapp_settings_update ON public.whatsapp_settings
  FOR UPDATE TO authenticated USING (private.is_org_admin(org_id)) WITH CHECK (private.is_org_admin(org_id));

-- Consumidores: el personal de la tienda los ve (nombre y teléfono); nadie los escribe desde el navegador.
GRANT SELECT ON public.whatsapp_consumers TO authenticated;
CREATE POLICY whatsapp_consumers_select ON public.whatsapp_consumers
  FOR SELECT TO authenticated USING (private.is_org_staff(org_id));
