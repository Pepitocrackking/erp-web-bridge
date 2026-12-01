-- Fase 18.1: mensajes entrantes de WhatsApp (bot de pedidos).
--
-- Cómo fluye un mensaje entrante:
--   1. Meta llama al webhook de la API. La API verifica la firma `X-Hub-Signature-256` y resuelve la organización por
--      el número que recibió el mensaje (`phone_number_id` -> `whatsapp_numbers`): el bot no depende de un número
--      global, así sirve un número de la plataforma, uno por tienda o la cuenta de Meta de cada tienda.
--   2. Cada mensaje se anota en `whatsapp_inbound` (UNIQUE por id de mensaje de WhatsApp: un reintento de Meta no
--      lo duplica) y la API responde 200 enseguida. Nada se procesa dentro de la petición.
--   3. El motor de conversación (18.3) reclama las filas `pending` desde un tick interno.
--
-- Estas tablas las escribe y lee solo la API (conecta como `postgres`); los usuarios no tienen acceso, salvo que el
-- personal puede ver qué números tiene vinculados su organización.

CREATE TABLE public.whatsapp_numbers (
  -- Identificador del número en Meta (no es el teléfono). Un número pertenece a una sola organización.
  phone_number_id TEXT PRIMARY KEY CHECK (phone_number_id ~ '^[0-9]{5,30}$'),
  org_id          UUID NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  label           TEXT CHECK (label IS NULL OR length(label) <= 100),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX whatsapp_numbers_org_idx ON public.whatsapp_numbers (org_id);

CREATE TABLE public.whatsapp_inbound (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Orden de llegada. `received_at` no basta: los mensajes de una misma petición comparten la hora de la transacción.
  seq             BIGINT GENERATED ALWAYS AS IDENTITY,
  org_id          UUID NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  phone_number_id TEXT NOT NULL REFERENCES public.whatsapp_numbers (phone_number_id) ON DELETE CASCADE,
  -- Id del mensaje en WhatsApp («wamid.…»): único en todo WhatsApp, y la clave de la idempotencia.
  wa_message_id   TEXT NOT NULL UNIQUE CHECK (length(wa_message_id) BETWEEN 1 AND 255),
  -- Teléfono de quien escribe, en E.164 con «+».
  from_phone      TEXT NOT NULL CHECK (from_phone ~ '^\+[1-9][0-9]{7,14}$'),
  msg_type        TEXT NOT NULL CHECK (length(msg_type) BETWEEN 1 AND 40),
  -- El mensaje tal como lo manda Meta (texto, respuesta de botón o de lista). Sin el contenido multimedia.
  payload         JSONB NOT NULL,
  -- Momento en que lo envió la persona, según Meta (puede faltar).
  sent_at         TIMESTAMPTZ,
  received_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'ignored', 'failed')),
  attempts        INT NOT NULL DEFAULT 0,
  processed_at    TIMESTAMPTZ,
  error_detail    TEXT
);
-- Cola: lo pendiente en orden de llegada.
CREATE INDEX whatsapp_inbound_pending_idx ON public.whatsapp_inbound (seq) WHERE status = 'pending';
-- Conversación de un teléfono (panel y límites por teléfono).
CREATE INDEX whatsapp_inbound_phone_idx ON public.whatsapp_inbound (org_id, from_phone, received_at DESC);

ALTER TABLE public.whatsapp_numbers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_inbound ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_numbers, public.whatsapp_inbound FROM anon, authenticated;

-- El personal ve los números vinculados a su organización; nadie los cambia desde el navegador.
GRANT SELECT ON public.whatsapp_numbers TO authenticated;
CREATE POLICY whatsapp_numbers_select ON public.whatsapp_numbers
  FOR SELECT TO authenticated USING (private.is_org_staff(org_id));
