-- Fase 11 (tarea 11.1): releases del agente y actualización automática.
--
-- Una release es un ejecutable del agente publicado por quien opera la plataforma (script
-- `scripts/agent-release.mjs`, que firma con Ed25519). Es global, no de una organización: todas
-- las organizaciones reciben la misma. La API la sirve a los agentes (x-api-key) y los
-- administradores ven la versión vigente en el panel para avisar de agentes desactualizados.

CREATE TABLE public.agent_releases (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  version     TEXT NOT NULL CHECK (version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$'),
  platform    TEXT NOT NULL CHECK (platform ~ '^[a-z0-9]{2,16}-[a-z0-9]{2,16}$'),
  url         TEXT NOT NULL CHECK (length(url) BETWEEN 8 AND 2048),
  sha256      TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes  BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 209715200),
  -- Ed25519 en base64: 64 bytes = 88 caracteres con relleno.
  signature   TEXT NOT NULL CHECK (signature ~ '^[A-Za-z0-9+/]{86}==$'),
  notes       TEXT CHECK (notes IS NULL OR length(notes) <= 2000),
  -- Retirar una release defectuosa sin borrarla: deja de ofrecerse.
  is_active   BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (version, platform)
);

ALTER TABLE public.agent_releases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_releases FROM anon, authenticated;

-- Los usuarios autenticados solo leen lo necesario para el aviso de «agente desactualizado»:
-- nada de URL, hash ni firma. La API (rol postgres) lee todo para armar el manifiesto.
GRANT SELECT (version, platform, notes, is_active, created_at) ON public.agent_releases TO authenticated;
CREATE POLICY agent_releases_select ON public.agent_releases
  FOR SELECT TO authenticated USING (is_active);

-- Estado de la actualización automática que informa el agente en su latido (p. ej.
-- «revertida a 1.0.0: la 2.0.0 no arrancó»). Null cuando no hay nada que decir.
ALTER TABLE public.organizations ADD COLUMN agent_update_note TEXT;
GRANT SELECT (agent_update_note) ON public.organizations TO authenticated;
