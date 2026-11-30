-- Fase 16: planificador de las pasadas periódicas de la API con pg_cron + pg_net.
--
-- Una función sin servidor (Vercel) no puede tener `setInterval`: la API solo vive mientras atiende una petición. Las
-- tres pasadas periódicas (tasa automática, aviso de agente sin conexión por webhook y avisos de WhatsApp) tienen
-- endpoints internos `POST /v1/internal/tick/{rate|alerts|notifications}` protegidos por un secreto, y esta migración
-- hace que la propia base de datos los llame:
--
--   pg_cron (cada minuto; los avisos cada 10 s)  →  private.call_internal_tick(job)  →  pg_net (HTTP POST)  →  API
--
-- El secreto y la URL de la API NO están en el repositorio: viven en Supabase Vault (`internal_tick_secret` y
-- `internal_api_url`). Si faltan, la función no hace nada (así la pila local, el CI y los despliegues con Docker, donde
-- la API usa sus propios temporizadores, no cambian). Se cargan con `scripts/setup-tick.mjs` (ver docs/deploy-vercel.md).
--
-- Seguridad: la función es SECURITY DEFINER, solo ejecutable por el propietario (los roles de la API no la llaman) y
-- solo acepta los tres trabajos conocidos: no se puede usar para hacer peticiones a rutas arbitrarias.

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

CREATE FUNCTION private.call_internal_tick(p_job TEXT)
RETURNS BIGINT
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_base   TEXT;
  v_secret TEXT;
  v_id     BIGINT;
BEGIN
  IF p_job NOT IN ('rate', 'alerts', 'notifications') THEN
    RAISE EXCEPTION 'trabajo desconocido: %', p_job;
  END IF;

  SELECT decrypted_secret INTO v_base FROM vault.decrypted_secrets WHERE name = 'internal_api_url';
  SELECT decrypted_secret INTO v_secret FROM vault.decrypted_secrets WHERE name = 'internal_tick_secret';
  -- Sin configurar (pila local, CI, Docker): no hace nada.
  IF coalesce(v_base, '') = '' OR coalesce(v_secret, '') = '' THEN
    RETURN NULL;
  END IF;

  SELECT net.http_post(
    url := rtrim(v_base, '/') || '/v1/internal/tick/' || p_job,
    headers := jsonb_build_object('content-type', 'application/json', 'x-internal-secret', v_secret),
    body := '{}'::jsonb,
    -- La API de Vercel tiene un máximo de 30 s por petición.
    timeout_milliseconds := 30000
  ) INTO v_id;
  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION private.call_internal_tick(TEXT) FROM PUBLIC, anon, authenticated;

-- `cron.schedule` con nombre reemplaza el trabajo si ya existe: la migración se puede repetir.
SELECT cron.schedule('erp-tick-rate', '* * * * *', $$SELECT private.call_internal_tick('rate')$$);
SELECT cron.schedule('erp-tick-alerts', '* * * * *', $$SELECT private.call_internal_tick('alerts')$$);
-- Los avisos de WhatsApp se esperan en segundos (un «pedido recibido» tarde pierde sentido).
SELECT cron.schedule('erp-tick-notifications', '10 seconds', $$SELECT private.call_internal_tick('notifications')$$);
