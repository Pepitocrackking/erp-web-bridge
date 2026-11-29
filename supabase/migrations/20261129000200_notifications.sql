-- Fase 14: notificaciones por WhatsApp.
--
-- Cómo fluye un aviso:
--   1. Algo pasa en la base (pedido nuevo, enviado al ERP o rechazado, acceso aprobado) y un TRIGGER lo anota en
--      `notification_events` (una fila por hecho; UNIQUE (org_id, type, ref) lo hace idempotente). Los eventos de
--      «agente sin conexión» los anota la API. Si la organización no tiene los avisos activados, no se anota nada.
--   2. La API (NotificationsService) convierte cada evento en mensajes de `notification_outbox`: uno por
--      destinatario con consentimiento y plantilla activa. UNIQUE (event_id, template_key, phone) = una sola vez.
--   3. La API envía lo pendiente por el proveedor (WhatsApp Cloud API), con reintentos y caducidad.
--
-- Consentimiento: sin una fila activa en `notification_recipients` (consent_at y sin revoked_at) NO se envía nada.
-- El comprador da su consentimiento él mismo (al pedir acceso o desde su cuenta); el personal lo registra el
-- administrador de su propia organización.

-- ---------------------------------------------------------------------------
-- Ajustes por organización
-- ---------------------------------------------------------------------------
CREATE TABLE public.notification_settings (
  org_id     UUID PRIMARY KEY REFERENCES public.organizations (id) ON DELETE CASCADE,
  -- Apagado por defecto: nadie recibe avisos hasta que un administrador los active.
  enabled    BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TRIGGER notification_settings_set_updated_at BEFORE UPDATE ON public.notification_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Plantillas: nombre e idioma en Meta, y si el aviso está activo. Sin fila se usan los valores por defecto del código
-- (packages/shared-types/src/notifications.ts), con el aviso activo.
CREATE TABLE public.notification_templates (
  org_id        UUID NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  template_key  TEXT NOT NULL CHECK (template_key IN (
    'order_received_customer', 'order_received_staff', 'order_synced_customer', 'order_rejected_customer',
    'order_rejected_staff', 'access_approved_customer', 'agent_offline_staff'
  )),
  enabled       BOOLEAN NOT NULL DEFAULT true,
  template_name TEXT NOT NULL CHECK (template_name ~ '^[a-z0-9_]{1,255}$'),
  language      TEXT NOT NULL CHECK (language ~ '^[a-z]{2,3}(_[A-Z]{2})?$'),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, template_key)
);

CREATE TRIGGER notification_templates_set_updated_at BEFORE UPDATE ON public.notification_templates
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Destinatarios con consentimiento
-- ---------------------------------------------------------------------------
CREATE TABLE public.notification_recipients (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id         UUID NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  -- staff: personal que recibe avisos internos. customer: comprador que recibe avisos de sus pedidos.
  kind           TEXT NOT NULL CHECK (kind IN ('staff', 'customer')),
  -- Solo el comprador: su usuario (para que gestione su propio teléfono) y el cliente B2B al que pertenece.
  user_id        UUID REFERENCES auth.users (id) ON DELETE CASCADE,
  customer_id    UUID,
  label          TEXT CHECK (label IS NULL OR length(label) <= 100),
  phone          TEXT NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  -- Cuándo y cómo dio su consentimiento. Sin consentimiento no hay fila: nunca se guarda un teléfono «a medias».
  consent_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  consent_source TEXT NOT NULL CHECK (consent_source IN ('admin', 'customer_web', 'access_request')),
  -- Retirar el consentimiento no borra el registro (queda constancia): deja de recibir avisos.
  revoked_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, customer_id) REFERENCES public.b2b_customers (org_id, id) ON DELETE CASCADE,
  CHECK ((kind = 'customer') = (customer_id IS NOT NULL)),
  CHECK ((kind = 'customer') = (user_id IS NOT NULL))
);

-- Un teléfono no se repite dentro de lo mismo (personal de la organización, o un cliente) y un comprador tiene uno.
CREATE UNIQUE INDEX notification_recipients_staff_phone_idx
  ON public.notification_recipients (org_id, phone) WHERE kind = 'staff';
CREATE UNIQUE INDEX notification_recipients_customer_phone_idx
  ON public.notification_recipients (org_id, customer_id, phone) WHERE kind = 'customer';
CREATE UNIQUE INDEX notification_recipients_user_idx
  ON public.notification_recipients (org_id, user_id) WHERE kind = 'customer';
CREATE INDEX notification_recipients_customer_idx
  ON public.notification_recipients (org_id, customer_id) WHERE kind = 'customer';

CREATE TRIGGER notification_recipients_set_updated_at BEFORE UPDATE ON public.notification_recipients
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Eventos y cola de envíos (solo los toca la API y los triggers; el personal lee la cola)
-- ---------------------------------------------------------------------------
CREATE TABLE public.notification_events (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  org_id       UUID NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  type         TEXT NOT NULL CHECK (type IN ('order_received', 'order_synced', 'order_rejected', 'access_approved', 'agent_offline')),
  -- Identifica el hecho (id del pedido, de la solicitud...): el mismo hecho no genera dos eventos.
  ref          TEXT NOT NULL CHECK (length(ref) BETWEEN 1 AND 200),
  payload      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  UNIQUE (org_id, type, ref)
);
CREATE INDEX notification_events_pending_idx ON public.notification_events (id) WHERE processed_at IS NULL;

CREATE TABLE public.notification_outbox (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              UUID NOT NULL REFERENCES public.organizations (id) ON DELETE CASCADE,
  event_id            BIGINT NOT NULL REFERENCES public.notification_events (id) ON DELETE CASCADE,
  template_key        TEXT NOT NULL,
  recipient_id        UUID,
  recipient_kind      TEXT NOT NULL CHECK (recipient_kind IN ('staff', 'customer')),
  phone               TEXT NOT NULL CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  template_name       TEXT NOT NULL,
  language            TEXT NOT NULL,
  -- Parámetros posicionales ya saneados, en orden: ["A1B2C3D4", "USD 12,30"].
  params              JSONB NOT NULL CHECK (jsonb_typeof(params) = 'array'),
  -- pending: espera su turno. sending: la API lo está enviando. sent: aceptado por el proveedor.
  -- failed: error permanente o intentos agotados. skipped: se canceló (retiró el consentimiento). expired: caducó.
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed', 'skipped', 'expired')),
  attempts            INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at          TIMESTAMPTZ NOT NULL,
  last_error          TEXT CHECK (last_error IS NULL OR length(last_error) <= 1000),
  provider_message_id TEXT,
  sent_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- «Una sola vez»: el mismo aviso al mismo teléfono por el mismo evento no se encola dos veces.
  UNIQUE (event_id, template_key, phone),
  FOREIGN KEY (org_id, recipient_id) REFERENCES public.notification_recipients (org_id, id) ON DELETE SET NULL (recipient_id)
);
CREATE INDEX notification_outbox_due_idx ON public.notification_outbox (next_attempt_at) WHERE status = 'pending';
CREATE INDEX notification_outbox_org_idx ON public.notification_outbox (org_id, created_at DESC);

CREATE TRIGGER notification_outbox_set_updated_at BEFORE UPDATE ON public.notification_outbox
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- «Agente sin conexión»: la API recuerda aquí que ya avisó de esta caída (como agent_offline_notified_at del webhook,
-- pero independiente de él: pueden usarse por separado).
ALTER TABLE public.organizations ADD COLUMN agent_offline_wa_notified_at TIMESTAMPTZ;

-- ---------------------------------------------------------------------------
-- Pedir acceso con teléfono y consentimiento (opcionales)
-- ---------------------------------------------------------------------------
ALTER TABLE public.customer_access_requests
  ADD COLUMN whatsapp_phone      TEXT CHECK (whatsapp_phone IS NULL OR whatsapp_phone ~ '^\+[1-9][0-9]{7,14}$'),
  ADD COLUMN whatsapp_consent_at TIMESTAMPTZ,
  ADD CONSTRAINT customer_access_requests_whatsapp_chk CHECK ((whatsapp_phone IS NULL) = (whatsapp_consent_at IS NULL));

DROP FUNCTION public.request_customer_access(TEXT, TEXT, TEXT);

CREATE FUNCTION public.request_customer_access(
  p_org_slug         TEXT,
  p_tax_id           TEXT,
  p_business_name    TEXT DEFAULT NULL,
  -- Teléfono en E.164 y consentimiento explícito: solo si ambos vienen se guardan.
  p_whatsapp_phone   TEXT DEFAULT NULL,
  p_whatsapp_consent BOOLEAN DEFAULT false
)
RETURNS public.customer_access_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_org   UUID;
  v_name  TEXT;
  v_email TEXT;
  v_phone TEXT := nullif(btrim(coalesce(p_whatsapp_phone, '')), '');
  v_req   public.customer_access_requests;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated' USING ERRCODE = '28000';
  END IF;
  IF length(btrim(coalesce(p_tax_id, ''))) NOT BETWEEN 1 AND 40
     OR private.normalize_tax_id(p_tax_id) = '' THEN
    RAISE EXCEPTION 'invalid_tax_id';
  END IF;
  IF v_phone IS NOT NULL THEN
    IF v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
      RAISE EXCEPTION 'invalid_phone';
    END IF;
    IF NOT coalesce(p_whatsapp_consent, false) THEN
      RAISE EXCEPTION 'consent_required'; -- un teléfono sin consentimiento no se guarda
    END IF;
  END IF;

  SELECT o.id, o.name INTO v_org, v_name
    FROM public.organizations o
   WHERE o.slug = lower(btrim(coalesce(p_org_slug, ''))) AND o.is_active;
  IF v_org IS NULL THEN
    RAISE EXCEPTION 'org_not_found';
  END IF;

  IF EXISTS (SELECT 1 FROM public.org_members m WHERE m.org_id = v_org AND m.user_id = v_uid) THEN
    RAISE EXCEPTION 'already_member';
  END IF;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_uid;

  INSERT INTO public.customer_access_requests
    (org_id, user_id, email, org_name, tax_id, business_name, whatsapp_phone, whatsapp_consent_at)
  VALUES (v_org, v_uid, coalesce(v_email, ''), v_name, btrim(p_tax_id), nullif(btrim(coalesce(p_business_name, '')), ''),
          v_phone, CASE WHEN v_phone IS NULL THEN NULL ELSE now() END)
  ON CONFLICT (org_id, user_id) DO UPDATE
    SET tax_id              = EXCLUDED.tax_id,
        business_name       = EXCLUDED.business_name,
        email               = EXCLUDED.email,
        org_name            = EXCLUDED.org_name,
        whatsapp_phone      = EXCLUDED.whatsapp_phone,
        whatsapp_consent_at = EXCLUDED.whatsapp_consent_at,
        status              = 'pending',
        customer_id         = NULL,
        decision_note       = NULL,
        decided_by          = NULL,
        decided_at          = NULL
  RETURNING * INTO v_req;
  RETURN v_req;
END;
$$;

REVOKE ALL ON FUNCTION public.request_customer_access(TEXT, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_customer_access(TEXT, TEXT, TEXT, TEXT, BOOLEAN) TO authenticated;

-- ---------------------------------------------------------------------------
-- Triggers: anotan los eventos. SECURITY DEFINER porque quien dispara el hecho (el comprador, la API, un admin) no
-- tiene permiso sobre estas tablas. No devuelven nada ni lanzan: un fallo de avisos nunca debe impedir un pedido.
-- ---------------------------------------------------------------------------
CREATE FUNCTION private.notifications_enabled(p_org UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$ SELECT coalesce((SELECT s.enabled FROM public.notification_settings s WHERE s.org_id = p_org), false) $$;

CREATE FUNCTION private.emit_order_notification()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT private.notifications_enabled(NEW.org_id) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.notification_events (org_id, type, ref, payload)
    VALUES (NEW.org_id, 'order_received', NEW.id::text,
            jsonb_build_object('order_id', NEW.id, 'customer_id', NEW.customer_id, 'total_usd', NEW.total_usd))
    ON CONFLICT (org_id, type, ref) DO NOTHING;
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'synced_to_erp' THEN
      INSERT INTO public.notification_events (org_id, type, ref, payload)
      VALUES (NEW.org_id, 'order_synced', NEW.id::text,
              jsonb_build_object('order_id', NEW.id, 'customer_id', NEW.customer_id, 'total_usd', NEW.total_usd,
                                 'erp_order_reference', NEW.erp_order_reference))
      ON CONFLICT (org_id, type, ref) DO NOTHING;
    ELSIF NEW.status IN ('error', 'rejected') THEN
      -- Un pedido puede fallar, reintentarse y volver a fallar: cada fallo es un hecho distinto.
      INSERT INTO public.notification_events (org_id, type, ref, payload)
      VALUES (NEW.org_id, 'order_rejected', NEW.id::text || ':' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSUS'),
              jsonb_build_object('order_id', NEW.id, 'customer_id', NEW.customer_id, 'total_usd', NEW.total_usd,
                                 'reason', NEW.error_detail))
      ON CONFLICT (org_id, type, ref) DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER web_orders_emit_notification
  AFTER INSERT OR UPDATE OF status ON public.web_orders
  FOR EACH ROW EXECUTE FUNCTION private.emit_order_notification();

-- Al aprobar una solicitud: si pidió avisos con consentimiento, queda registrado como destinatario (aunque los avisos
-- de la organización estén apagados: el consentimiento es un dato del comprador, no de la configuración), y se anota
-- el evento «acceso aprobado» si están activos.
CREATE FUNCTION private.emit_access_notification()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'approved' AND OLD.status IS DISTINCT FROM 'approved' THEN
    IF NEW.whatsapp_phone IS NOT NULL AND NEW.whatsapp_consent_at IS NOT NULL AND NEW.customer_id IS NOT NULL THEN
      INSERT INTO public.notification_recipients (org_id, kind, user_id, customer_id, phone, consent_at, consent_source)
      VALUES (NEW.org_id, 'customer', NEW.user_id, NEW.customer_id, NEW.whatsapp_phone, NEW.whatsapp_consent_at, 'access_request')
      ON CONFLICT DO NOTHING;
    END IF;
    IF private.notifications_enabled(NEW.org_id) THEN
      INSERT INTO public.notification_events (org_id, type, ref, payload)
      VALUES (NEW.org_id, 'access_approved', NEW.id::text || ':' || coalesce(extract(epoch FROM NEW.decided_at)::bigint::text, '0'),
              jsonb_build_object('request_id', NEW.id, 'user_id', NEW.user_id, 'customer_id', NEW.customer_id,
                                 'business_name', NEW.business_name, 'org_name', NEW.org_name))
      ON CONFLICT (org_id, type, ref) DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER customer_access_requests_emit_notification
  AFTER UPDATE OF status ON public.customer_access_requests
  FOR EACH ROW EXECUTE FUNCTION private.emit_access_notification();

REVOKE ALL ON FUNCTION private.notifications_enabled(UUID), private.emit_order_notification(), private.emit_access_notification()
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.notifications_enabled(UUID) TO authenticated;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
ALTER TABLE public.notification_settings   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_templates  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_recipients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_events     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_outbox     ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_settings, public.notification_templates, public.notification_recipients,
              public.notification_events, public.notification_outbox FROM anon, authenticated;

-- Ajustes y plantillas: el personal los ve; los administradores los gestionan.
GRANT SELECT, INSERT, UPDATE ON public.notification_settings TO authenticated;
CREATE POLICY notification_settings_select ON public.notification_settings
  FOR SELECT TO authenticated USING (private.is_org_staff(org_id));
CREATE POLICY notification_settings_insert ON public.notification_settings
  FOR INSERT TO authenticated WITH CHECK (private.is_org_admin(org_id));
CREATE POLICY notification_settings_update ON public.notification_settings
  FOR UPDATE TO authenticated USING (private.is_org_admin(org_id)) WITH CHECK (private.is_org_admin(org_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.notification_templates TO authenticated;
CREATE POLICY notification_templates_select ON public.notification_templates
  FOR SELECT TO authenticated USING (private.is_org_staff(org_id));
CREATE POLICY notification_templates_insert ON public.notification_templates
  FOR INSERT TO authenticated WITH CHECK (private.is_org_admin(org_id));
CREATE POLICY notification_templates_update ON public.notification_templates
  FOR UPDATE TO authenticated USING (private.is_org_admin(org_id)) WITH CHECK (private.is_org_admin(org_id));
CREATE POLICY notification_templates_delete ON public.notification_templates
  FOR DELETE TO authenticated USING (private.is_org_admin(org_id));

-- Destinatarios: el administrador ve y gestiona los de su organización (los del personal, y los de compradores solo
-- para ver o borrar); el comprador ve y gestiona únicamente SU fila.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.notification_recipients TO authenticated;
CREATE POLICY notification_recipients_select ON public.notification_recipients
  FOR SELECT TO authenticated
  USING (private.is_org_admin(org_id) OR (kind = 'customer' AND user_id = (SELECT auth.uid())));
CREATE POLICY notification_recipients_insert ON public.notification_recipients
  FOR INSERT TO authenticated
  WITH CHECK (
    (private.is_org_admin(org_id) AND kind = 'staff' AND consent_source = 'admin')
    OR (kind = 'customer' AND consent_source = 'customer_web'
        AND user_id = (SELECT auth.uid())
        AND customer_id IS NOT DISTINCT FROM private.member_customer_id(org_id)
        AND private.org_role(org_id) = 'customer'
        AND revoked_at IS NULL)
  );
CREATE POLICY notification_recipients_update ON public.notification_recipients
  FOR UPDATE TO authenticated
  USING (
    (private.is_org_admin(org_id) AND kind = 'staff')
    OR (kind = 'customer' AND user_id = (SELECT auth.uid()))
  )
  WITH CHECK (
    (private.is_org_admin(org_id) AND kind = 'staff' AND consent_source = 'admin')
    OR (kind = 'customer' AND user_id = (SELECT auth.uid())
        AND customer_id IS NOT DISTINCT FROM private.member_customer_id(org_id))
  );
CREATE POLICY notification_recipients_delete ON public.notification_recipients
  FOR DELETE TO authenticated
  USING (private.is_org_admin(org_id) OR (kind = 'customer' AND user_id = (SELECT auth.uid())));

-- Eventos: nadie los lee desde fuera (sin políticas). La cola: la lee el administrador (lleva teléfonos y textos).
GRANT SELECT ON public.notification_outbox TO authenticated;
CREATE POLICY notification_outbox_select ON public.notification_outbox
  FOR SELECT TO authenticated USING (private.is_org_admin(org_id));

-- Reintentar un envío fallido o caducado desde el panel. Solo cambia el estado de ESA fila de SU organización.
CREATE FUNCTION public.retry_notification(p_id UUID)
RETURNS public.notification_outbox
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row public.notification_outbox;
BEGIN
  SELECT * INTO v_row FROM public.notification_outbox WHERE id = p_id;
  IF NOT FOUND OR NOT private.is_org_admin(v_row.org_id) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_row.status NOT IN ('failed', 'expired') THEN
    RAISE EXCEPTION 'not_retryable';
  END IF;
  UPDATE public.notification_outbox
     SET status = 'pending', attempts = 0, next_attempt_at = now(), last_error = NULL,
         expires_at = greatest(expires_at, now() + interval '1 hour')
   WHERE id = p_id
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$$;
REVOKE ALL ON FUNCTION public.retry_notification(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retry_notification(UUID) TO authenticated;

-- ---------------------------------------------------------------------------
-- Tiempo real: el registro de envíos del panel se actualiza solo.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    CREATE PUBLICATION supabase_realtime;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'notification_outbox'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.notification_outbox;
  END IF;
END $$;
