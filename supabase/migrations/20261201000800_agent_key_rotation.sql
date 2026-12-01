-- Fase 20.5: rotación de la clave del agente con plazo de gracia.
--
-- Antes, cambiar la clave de un agente era un UPDATE manual: la vieja dejaba de valer al instante y el agente quedaba
-- sin conexión hasta que alguien editaba su agent.yaml. Ahora la organización guarda también el hash de la clave
-- ANTERIOR junto con un plazo: durante ese plazo valen las dos, el agente se actualiza con calma y, al vencer o al
-- revocarla a mano, la anterior deja de valer. Nunca se guardan claves, solo hashes (SHA-256).
--
-- Las columnas nuevas no se conceden a `authenticated` (el permiso es por columna, ver ..0200_rls): la API de usuarios no
-- las ve. Las funciones viven en `private` y solo las usa quien opera la plataforma (scripts/agent-key.mjs, con la
-- conexión de la API, `postgres`).

ALTER TABLE public.organizations
  ADD COLUMN api_key_hash_previous        TEXT UNIQUE,
  ADD COLUMN api_key_previous_expires_at  TIMESTAMPTZ,
  -- Última vez que el agente usó la clave anterior: mientras se mueva, el agente aún no migró.
  ADD COLUMN api_key_previous_last_used_at TIMESTAMPTZ,
  ADD COLUMN api_key_rotated_at           TIMESTAMPTZ,
  ADD CONSTRAINT organizations_prev_key_pair
    CHECK ((api_key_hash_previous IS NULL) = (api_key_previous_expires_at IS NULL)),
  ADD CONSTRAINT organizations_prev_key_differs
    CHECK (api_key_hash_previous IS NULL OR api_key_hash_previous <> api_key_hash);

-- Rota la clave: la actual pasa a ser la anterior (con plazo) y `p_new_hash` es la nueva actual. Con plazo 0 no se
-- conserva anterior (clave comprometida: deja de valer ya). Si ya hay una anterior vigente se niega, porque rotar otra
-- vez la perdería y cortaría a un agente que aún usa esa; con `p_force` se acepta.
CREATE FUNCTION private.rotate_agent_key(p_slug TEXT, p_new_hash TEXT, p_grace_seconds INT, p_force BOOLEAN DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  o public.organizations%ROWTYPE;
  expires TIMESTAMPTZ;
BEGIN
  IF p_new_hash IS NULL OR p_new_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid_hash';
  END IF;
  IF p_grace_seconds IS NULL OR p_grace_seconds < 0 OR p_grace_seconds > 30 * 86400 THEN
    RAISE EXCEPTION 'invalid_grace';
  END IF;
  SELECT * INTO o FROM public.organizations WHERE slug = p_slug FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'org_not_found';
  END IF;
  IF o.api_key_hash = p_new_hash THEN
    RAISE EXCEPTION 'same_key';
  END IF;
  IF o.api_key_hash_previous IS NOT NULL AND o.api_key_previous_expires_at > now() AND NOT p_force THEN
    RAISE EXCEPTION 'rotation_in_progress';
  END IF;
  expires := CASE WHEN p_grace_seconds = 0 THEN NULL ELSE now() + make_interval(secs => p_grace_seconds) END;
  -- Se suelta primero la anterior (UNIQUE) para que la actual pueda ocupar su lugar sin chocar.
  UPDATE public.organizations
     SET api_key_hash_previous = NULL, api_key_previous_expires_at = NULL, api_key_previous_last_used_at = NULL
   WHERE id = o.id;
  UPDATE public.organizations
     SET api_key_hash = p_new_hash,
         api_key_hash_previous = CASE WHEN expires IS NULL THEN NULL ELSE o.api_key_hash END,
         api_key_previous_expires_at = expires,
         api_key_rotated_at = now()
   WHERE id = o.id;
  RETURN jsonb_build_object('previous_expires_at', expires);
END;
$$;

-- Revoca la clave anterior ya (el agente ya migró, o se sospecha de ella).
CREATE FUNCTION private.revoke_previous_agent_key(p_slug TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE n INT;
BEGIN
  UPDATE public.organizations
     SET api_key_hash_previous = NULL, api_key_previous_expires_at = NULL, api_key_previous_last_used_at = NULL
   WHERE slug = p_slug AND api_key_hash_previous IS NOT NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n > 0;
END;
$$;

REVOKE ALL ON FUNCTION private.rotate_agent_key(TEXT, TEXT, INT, BOOLEAN), private.revoke_previous_agent_key(TEXT)
  FROM PUBLIC, anon, authenticated;
