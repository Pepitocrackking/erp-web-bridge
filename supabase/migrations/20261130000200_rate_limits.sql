-- Fase 16: rate limiting compartido entre instancias de la API.
--
-- El contador en memoria de `@nestjs/throttler` es por proceso: en una función sin servidor cada instancia lleva el
-- suyo (y una instancia nueva empieza en cero), así que no limita nada de verdad. Con `RATE_LIMIT_STORE=postgres` la
-- API cuenta aquí: una fila por clave (ruta + grupo + IP) con ventana fija, actualizada con un único UPSERT atómico,
-- de modo que dos instancias concurrentes suman sobre el mismo contador.
--
-- La tabla vive en `private` y solo la usa la API, que conecta como propietario: RLS activado y sin políticas, sin
-- permisos para ningún rol de la API REST. Las filas vencidas las borra `pg_cron`.

CREATE TABLE private.rate_limit_hits (
  key        TEXT PRIMARY KEY,
  hits       INTEGER NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX rate_limit_hits_expires_idx ON private.rate_limit_hits (expires_at);

ALTER TABLE private.rate_limit_hits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.rate_limit_hits FROM PUBLIC, anon, authenticated, service_role;

-- Limpieza: lo que venció hace más de 5 minutos ya no cuenta para nada.
SELECT cron.schedule(
  'erp-rate-limit-cleanup',
  '*/5 * * * *',
  $$DELETE FROM private.rate_limit_hits WHERE expires_at < now() - interval '5 minutes'$$
);
