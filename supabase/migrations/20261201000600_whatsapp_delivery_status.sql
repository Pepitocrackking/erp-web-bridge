-- Estados de entrega de lo que envía el bot (Fase 20.1).
--
-- `whatsapp_outbound.status` dice si SALIÓ de nuestro lado (sent, failed…). Meta avisa después, por el webhook, si el
-- mensaje se ENTREGÓ, se LEYÓ o NO PUDO entregarse (p. ej. 131031 «Business Account locked»: la API acepta el envío y
-- luego no lo entrega). Esas columnas guardan ese segundo hilo, aparte, para no mezclar «lo mandé» con «llegó».
-- Las escribe solo la API (conecta como `postgres`).

ALTER TABLE public.whatsapp_outbound
  ADD COLUMN delivery_status TEXT CHECK (delivery_status IN ('failed', 'delivered', 'read')),
  ADD COLUMN delivery_at     TIMESTAMPTZ,
  ADD COLUMN delivery_code   INT,
  ADD COLUMN delivery_title  TEXT CHECK (delivery_title IS NULL OR length(delivery_title) <= 200);

-- Los avisos de Meta traen el id del mensaje (wamid): se busca por él.
CREATE INDEX whatsapp_outbound_wamid_idx ON public.whatsapp_outbound (wa_message_id) WHERE wa_message_id IS NOT NULL;
