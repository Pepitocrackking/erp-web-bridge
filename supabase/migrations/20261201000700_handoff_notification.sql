-- Fase 20.2: avisar a la tienda cuando el bot pasa una conversación a una persona.
--
-- Hasta ahora el traspaso (el cliente pide un asesor, el bot no lo entiende dos veces seguidas, el pedido supera su
-- crédito o su teléfono no se puede identificar) solo se veía abriendo el panel de conversaciones. Ahora, si la
-- organización tiene los avisos activados, se anota un evento `conversation_handoff` y la API avisa por WhatsApp al
-- personal con consentimiento (plantilla nueva `conversation_handoff_staff`).
--
-- Solo avisa del traspaso que hace el BOT: cuando una persona toma el control desde el panel no cambia
-- `handoff_reason`, así que no se avisa de lo que ella misma hizo.

ALTER TABLE public.notification_events DROP CONSTRAINT notification_events_type_check;
ALTER TABLE public.notification_events ADD CONSTRAINT notification_events_type_check
  CHECK (type IN ('order_received', 'order_synced', 'order_rejected', 'access_approved', 'agent_offline',
                  'conversation_handoff'));

ALTER TABLE public.notification_templates DROP CONSTRAINT notification_templates_template_key_check;
ALTER TABLE public.notification_templates ADD CONSTRAINT notification_templates_template_key_check
  CHECK (template_key IN (
    'order_received_customer', 'order_received_staff', 'order_synced_customer', 'order_rejected_customer',
    'order_rejected_staff', 'access_approved_customer', 'agent_offline_staff', 'conversation_handoff_staff'
  ));

CREATE FUNCTION private.emit_handoff_notification()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.handoff_reason IS NULL THEN
    RETURN NEW;
  END IF;
  -- Un traspaso nuevo cambia la razón o la hora; una persona que toma el control o cualquier otro cambio, no.
  IF NEW.handoff_reason IS NOT DISTINCT FROM OLD.handoff_reason AND NEW.handoff_at IS NOT DISTINCT FROM OLD.handoff_at THEN
    RETURN NEW;
  END IF;
  IF NOT private.notifications_enabled(NEW.org_id) THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.notification_events (org_id, type, ref, payload)
  VALUES (NEW.org_id, 'conversation_handoff',
          NEW.phone || ':' || (extract(epoch FROM coalesce(NEW.handoff_at, now())) * 1000000)::bigint::text,
          jsonb_build_object('phone', NEW.phone, 'reason', NEW.handoff_reason))
  ON CONFLICT (org_id, type, ref) DO NOTHING;
  RETURN NEW;
END;
$$;

CREATE TRIGGER whatsapp_conversations_emit_handoff
  AFTER UPDATE OF handoff_reason, handoff_at ON public.whatsapp_conversations
  FOR EACH ROW EXECUTE FUNCTION private.emit_handoff_notification();

-- Como las demás funciones de `private`: nadie la llama desde fuera.
REVOKE ALL ON FUNCTION private.emit_handoff_notification() FROM PUBLIC, anon, authenticated;
