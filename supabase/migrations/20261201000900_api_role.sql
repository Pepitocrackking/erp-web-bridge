-- Fase 20.6: rol de base de datos propio para la API, con los mínimos privilegios.
--
-- Hasta ahora la API conectaba como `postgres`: el dueño de todo. Quien lograra ejecutar SQL a través de la API
-- (una inyección, una dependencia comprometida, un secreto filtrado) podía borrar tablas, leer `auth.users` (hashes de
-- contraseñas), el Vault o cambiar roles. Con `erp_api` la API sigue funcionando igual, pero solo puede lo que el código
-- hace de verdad:
--
--   * sin superusuario, sin crear bases, roles ni objetos, sin tocar `auth`, `vault`, `storage`, `cron`;
--   * en cada tabla, solo SELECT / INSERT / UPDATE de lo que usa (ninguna tabla da DELETE ni TRUNCATE a la API);
--   * en `organizations`, UPDATE solo de las columnas de estado que escribe la API (no la clave del agente, que se rota
--     con `private.rotate_agent_key`, ni el nombre, el slug ni el tipo de ERP);
--   * BYPASSRLS: el aislamiento entre organizaciones de las rutas del agente lo hace el código (`org_id` sale de la
--     clave), como antes; las rutas de usuario siguen pasando por RLS con `SET LOCAL ROLE authenticated`.
--
-- Una tabla nueva NO es visible para la API hasta que una migración se lo conceda: es a propósito (hay una prueba que
-- lo vigila). El rol se crea SIN contraseña, o sea sin poder entrar: la contraseña la pone `scripts/setup-api-role.mjs`
-- en la nube y el seed (solo local) en desarrollo.

CREATE ROLE erp_api LOGIN BYPASSRLS NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;

-- Para las rutas de usuario: `SET LOCAL ROLE authenticated` exige ser miembro. NOINHERIT: no hereda sus permisos.
GRANT authenticated TO erp_api;

GRANT USAGE ON SCHEMA public TO erp_api;
GRANT USAGE ON SCHEMA private TO erp_api;

-- Solo lectura.
GRANT SELECT ON
  public.agent_releases,
  public.notification_recipients,
  public.notification_settings,
  public.notification_templates,
  public.org_members,
  public.price_lists,
  public.product_price_tiers,
  public.product_prices,
  public.whatsapp_numbers,
  public.whatsapp_settings
TO erp_api;

-- Lectura y escritura (sin borrar).
GRANT SELECT, INSERT, UPDATE ON
  public.b2b_customers,
  public.notification_events,
  public.notification_outbox,
  public.products,
  public.sync_logs,
  public.web_orders,
  public.whatsapp_consumers,
  public.whatsapp_conversations,
  public.whatsapp_inbound,
  public.whatsapp_outbound
TO erp_api;

-- Las tasas solo se anotan (cada una es un hecho histórico): nunca se corrigen ni se borran.
GRANT SELECT, INSERT ON public.exchange_rates TO erp_api;

-- Organizaciones: se leen y se actualiza solo su estado.
GRANT SELECT ON public.organizations TO erp_api;
GRANT UPDATE (
  last_sync_at, last_heartbeat_at, agent_version, agent_update_note,
  agent_offline_notified_at, agent_offline_wa_notified_at,
  rate_auto_checked_at, rate_auto_status, rate_auto_detail, rate_auto_provider, rate_auto_ok_at,
  api_key_previous_last_used_at
) ON public.organizations TO erp_api;

-- Contador de rate limiting compartido entre instancias (Fase 16).
GRANT SELECT, INSERT, UPDATE ON private.rate_limit_hits TO erp_api;
