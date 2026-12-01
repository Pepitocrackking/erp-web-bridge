-- Fase 18.3: motor de conversación del bot de pedidos por WhatsApp.
--
-- Una conversación es (organización, teléfono). Guarda en qué paso va (`state`), lo que lleva elegido (`context`:
-- SKU y cantidades, NUNCA precios: el precio, el total y el crédito los decide la API al cotizar y al crear el pedido)
-- y si la atiende el bot o una persona (`mode`). Todo el estado vive en la base: la API en Vercel no tiene memoria
-- entre peticiones.
--
-- Cómo fluye: el webhook anota el mensaje en `whatsapp_inbound` (18.1); un tick interno lo toma, el motor decide qué
-- contestar y, EN LA MISMA TRANSACCIÓN, marca el mensaje como hecho y deja las respuestas en `whatsapp_outbound`
-- (UNIQUE (inbound_id, seq)): un mensaje se contesta exactamente una vez aunque el tick se repita. Otro paso (18.4) envía
-- lo pendiente de `whatsapp_outbound` por la Cloud API.

CREATE TABLE public.whatsapp_conversations (
  org_id          UUID NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  phone           TEXT NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  state           TEXT NOT NULL DEFAULT 'menu' CHECK (length(state) BETWEEN 1 AND 40),
  context         JSONB NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(context) = 'object'),
  -- bot: contesta el motor. human: una persona de la tienda; el bot calla hasta que se lo devuelvan.
  mode            TEXT NOT NULL DEFAULT 'bot' CHECK (mode IN ('bot', 'human')),
  -- Mensajes seguidos que el bot no entendió (a los 2 pasa a una persona).
  misses          INT NOT NULL DEFAULT 0 CHECK (misses >= 0),
  handoff_reason  TEXT CHECK (handoff_reason IS NULL OR handoff_reason IN ('requested', 'misses', 'credit', 'blocked')),
  handoff_at      TIMESTAMPTZ,
  -- Último mensaje del cliente: de él cuenta la ventana de 24 h para contestar con texto libre (18.4).
  last_inbound_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, phone)
);
CREATE INDEX whatsapp_conversations_human_idx ON public.whatsapp_conversations (org_id, handoff_at DESC)
  WHERE mode = 'human';

CREATE TRIGGER whatsapp_conversations_set_updated_at BEFORE UPDATE ON public.whatsapp_conversations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE public.whatsapp_outbound (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id        UUID NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  phone         TEXT NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  -- El mensaje entrante al que contesta y el orden dentro de la respuesta. Sin entrante (mensaje de una persona
  -- desde el panel) no hay clave de idempotencia: el NULL no choca con nada.
  inbound_id    UUID REFERENCES public.whatsapp_inbound (id) ON DELETE SET NULL,
  seq           SMALLINT NOT NULL DEFAULT 0,
  -- text | buttons | list (ver apps/api/src/whatsapp-bot/conversation/out.ts); `body` es el mensaje ya armado.
  kind          TEXT NOT NULL CHECK (kind IN ('text', 'buttons', 'list')),
  body          JSONB NOT NULL CHECK (jsonb_typeof(body) = 'object'),
  -- Quién lo escribió: el bot o una persona del personal (18.5).
  author        TEXT NOT NULL DEFAULT 'bot' CHECK (author IN ('bot', 'staff')),
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed', 'expired', 'skipped')),
  attempts      INT NOT NULL DEFAULT 0,
  wa_message_id TEXT,
  error_detail  TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at       TIMESTAMPTZ,
  UNIQUE (inbound_id, seq)
);
CREATE INDEX whatsapp_outbound_pending_idx ON public.whatsapp_outbound (created_at) WHERE status = 'pending';
CREATE INDEX whatsapp_outbound_phone_idx ON public.whatsapp_outbound (org_id, phone, created_at DESC);

ALTER TABLE public.whatsapp_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_outbound ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_conversations, public.whatsapp_outbound FROM anon, authenticated;

-- El personal de la tienda ve sus conversaciones (el panel de 18.5); nadie las escribe desde el navegador.
GRANT SELECT ON public.whatsapp_conversations, public.whatsapp_outbound TO authenticated;
CREATE POLICY whatsapp_conversations_select ON public.whatsapp_conversations
  FOR SELECT TO authenticated USING (private.is_org_staff(org_id));
CREATE POLICY whatsapp_outbound_select ON public.whatsapp_outbound
  FOR SELECT TO authenticated USING (private.is_org_staff(org_id));

-- ---------------------------------------------------------------------------
-- Origen del pedido
-- ---------------------------------------------------------------------------
-- `source_ref`: clave de idempotencia de quien crea el pedido por otro canal (el id del mensaje de WhatsApp que lo
-- confirmó). Un reintento devuelve el mismo pedido en vez de crear otro.
-- `contact_name` / `contact_phone`: quién lo pidió cuando el cliente del ERP es genérico («consumidor final»).
-- `pay_at_store`: es una reserva sin crédito; la persona paga al retirarla.
ALTER TABLE public.web_orders
  ADD COLUMN source_ref   TEXT CHECK (source_ref IS NULL OR length(source_ref) BETWEEN 1 AND 300),
  ADD COLUMN channel      TEXT NOT NULL DEFAULT 'web' CHECK (channel IN ('web', 'whatsapp')),
  ADD COLUMN contact_name TEXT CHECK (contact_name IS NULL OR length(contact_name) BETWEEN 1 AND 100),
  ADD COLUMN contact_phone TEXT CHECK (contact_phone IS NULL OR contact_phone ~ '^\+[1-9][0-9]{7,14}$'),
  ADD COLUMN pay_at_store BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX web_orders_source_ref_idx ON public.web_orders (org_id, source_ref) WHERE source_ref IS NOT NULL;
CREATE INDEX web_orders_contact_idx ON public.web_orders (org_id, customer_id, contact_phone)
  WHERE contact_phone IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Planificador: un trabajo nuevo, `whatsapp`, cada 10 segundos (la gente espera la respuesta en el chat).
-- Mismo mecanismo y mismas garantías que los de la Fase 16 (ver 20261130000100_internal_tick_cron.sql).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.call_internal_tick(p_job TEXT)
RETURNS BIGINT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_base   TEXT;
  v_secret TEXT;
  v_id     BIGINT;
BEGIN
  IF p_job NOT IN ('rate', 'alerts', 'notifications', 'whatsapp') THEN
    RAISE EXCEPTION 'trabajo desconocido: %', p_job;
  END IF;

  SELECT decrypted_secret INTO v_base FROM vault.decrypted_secrets WHERE name = 'internal_api_url';
  SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'internal_tick_secret';
  IF coalesce(v_base, '') = '' OR coalesce(v_secret, '') = '' THEN
    RETURN NULL;
  END IF;

  SELECT net.http_post(
    url := rtrim(v_base, '/') || '/v1/internal/tick/' || p_job,
    headers := jsonb_build_object('content-type', 'application/json', 'x-internal-secret', v_secret),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  ) INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION private.call_internal_tick(TEXT) FROM PUBLIC, anon, authenticated;

SELECT cron.schedule('erp-tick-whatsapp', '10 seconds', $$SELECT private.call_internal_tick('whatsapp')$$);

-- ---------------------------------------------------------------------------
-- Reclamo de mensajes entrantes
-- ---------------------------------------------------------------------------
-- El procesador no retiene una conexión durante toda la conversación (una función sin servidor tiene un pool de 1 a
-- 3 conexiones): reclama el mensaje (`processing` + `claimed_at`), decide, y lo cierra en una transacción corta. Un
-- reclamo que no se cierra en 60 s (la función murió) vuelve a `pending`.
ALTER TABLE public.whatsapp_inbound ADD COLUMN claimed_at TIMESTAMPTZ;
CREATE INDEX whatsapp_inbound_processing_idx ON public.whatsapp_inbound (org_id, from_phone)
  WHERE status = 'processing';
