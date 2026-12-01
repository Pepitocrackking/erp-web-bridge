-- Fase 18.5: el personal toma el control de una conversación del bot.
--
-- `taken_by`: quién la tomó (auditoría; se vacía al devolverla al bot).
-- `author_user_id`: la persona que escribió un mensaje saliente de `author = 'staff'`.
-- Los endpoints del panel los escribe la API (conecta como `postgres`), así que no hay nuevas políticas: el personal
-- sigue leyendo conversaciones y salientes por RLS, y los entrantes solo por la API.
ALTER TABLE public.whatsapp_conversations
  ADD COLUMN taken_by UUID REFERENCES auth.users (id) ON DELETE SET NULL;
ALTER TABLE public.whatsapp_outbound
  ADD COLUMN author_user_id UUID REFERENCES auth.users (id) ON DELETE SET NULL;
