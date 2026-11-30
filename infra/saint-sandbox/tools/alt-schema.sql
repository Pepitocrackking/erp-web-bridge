-- Variante ALTERADA del sandbox de Saint (base SAINT_ALT), para probar la herramienta de validación (Fase 15).
-- Se crea con `bash scripts/saint-sandbox.sh alt`: copia el esquema y los datos de SAINT_DEMO y le aplica estos cambios,
-- que imitan lo que cambia entre versiones o instalaciones reales de Saint:
--
--   1. SAPROD.Precio1   -> PrecioDetal      columna RENOMBRADA
--   2. SACLIE.LimiteCred -> LimiteCredito   columna RENOMBRADA
--   3. SAINSTA          -> SAINSTANCIA      tabla RENOMBRADA
--   4. SAPROD.CodInst   (eliminada)         columna FALTANTE, sin reemplazo posible
--
-- El mapeo base (mapping.saint.yaml) falla contra esta base; la variante infra/saint-sandbox/variants/mapping.saint.alt.yaml
-- (que extiende al base) la valida sin errores. NO es un Saint real: es un esquema supuesto.

USE SAINT_ALT;
GO

EXEC sp_rename N'dbo.SAPROD.Precio1', N'PrecioDetal', N'COLUMN';
GO
EXEC sp_rename N'dbo.SACLIE.LimiteCred', N'LimiteCredito', N'COLUMN';
GO
EXEC sp_rename N'dbo.SAINSTA', N'SAINSTANCIA';
GO

-- CodInst tiene una clave foránea a SAINSTA: se quita antes de eliminar la columna.
ALTER TABLE dbo.SAPROD DROP CONSTRAINT FK_SAPROD_SAINSTA;
GO
ALTER TABLE dbo.SAPROD DROP COLUMN CodInst;
GO
