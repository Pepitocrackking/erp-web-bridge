-- Fase 18.4: envío de las respuestas del bot por la Cloud API.
--
-- `whatsapp_outbound` (18.3) es la cola de lo que el bot (o una persona de la tienda, 18.5) quiere decir. Aquí se le da
-- lo que hace falta para enviarlo sin duplicar ni desordenar:
--   - `phone_number_id`: desde QUÉ número sale (el que recibió el mensaje del cliente). Si falta (un mensaje del
--     personal), se usa el único número de la organización.
--   - `status = 'sending'` + `claimed_at`: un envío en curso; si se queda así más de 2 minutos (la función murió) vuelve
--     a la cola.
--   - `next_attempt_at`: espera entre reintentos.
--   - `via_template`: se envió la plantilla de reapertura en lugar del contenido (la ventana de 24 h estaba cerrada).
-- Los mensajes de un teléfono salen UNO a la vez y en orden de `id`.

ALTER TABLE public.whatsapp_outbound
  ADD COLUMN phone_number_id TEXT CHECK (phone_number_id IS NULL OR phone_number_id ~ '^[0-9]{5,30}$'),
  ADD COLUMN next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN claimed_at      TIMESTAMPTZ,
  ADD COLUMN via_template    BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.whatsapp_outbound DROP CONSTRAINT whatsapp_outbound_status_check;
ALTER TABLE public.whatsapp_outbound
  ADD CONSTRAINT whatsapp_outbound_status_check
  CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'expired', 'skipped'));

-- Lo que el enviador consulta: lo pendiente por teléfono, en orden.
DROP INDEX public.whatsapp_outbound_pending_idx;
CREATE INDEX whatsapp_outbound_pending_idx ON public.whatsapp_outbound (org_id, phone, id)
  WHERE status IN ('pending', 'sending');
-- Tope por hora y por teléfono (anti-abuso).
CREATE INDEX whatsapp_outbound_sent_idx ON public.whatsapp_outbound (org_id, phone, created_at)
  WHERE status IN ('sent', 'sending');
