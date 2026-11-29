-- Rol DEDICADO del agente en el sandbox supuesto de Chrystal: segunda capa de la garantía de "cero riesgo contable".
-- El agente debe conectarse con este rol, no con el propietario de la base. Aunque el código del agente tuviera un
-- error, PostgreSQL rechaza cualquier escritura fuera de los borradores.
--
--   - LEE: categorías, artículos y clientes (lo que sincroniza).
--   - ESCRIBE: solo INSERT en las dos tablas del borrador (y usa el correlativo). Sin UPDATE, DELETE ni TRUNCATE.
--   - NO TOCA las tablas fiscales: sin ningún privilegio.
--
-- Contraseña de DESARROLLO, solo para este sandbox con datos ficticios. En un Chrystal real, el administrador crea su
-- propio rol con estos mismos permisos y una contraseña propia.

CREATE ROLE erp_agent LOGIN PASSWORD 'agent_demo_2026'
    NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CONNECT ON DATABASE chrystal_demo TO erp_agent;
GRANT USAGE ON SCHEMA public TO erp_agent;

GRANT SELECT ON categorias, articulos, clientes TO erp_agent;
GRANT SELECT, INSERT ON pedidos_web, pedidos_web_items TO erp_agent; -- leer lo escrito sirve para detectar el reintento
GRANT USAGE ON SEQUENCE seq_pedido_web TO erp_agent;
-- facturas, factura_items y cuentas_por_cobrar: sin privilegios (lo contable no se toca).
