-- Sandbox SUPUESTO de Chrystal (Cristal): esquema. PostgreSQL 16 como "motor SQL genérico".
--
-- ADVERTENCIA: NO está validado contra un Chrystal real. Ni el motor de base de datos ni los nombres de tablas y
-- columnas son datos confirmados: son un esquema plausible (en español, de un ERP administrativo venezolano) para
-- probar que el adaptador funciona con un motor distinto a SQL Server, con el mismo contrato. Si el Chrystal de un
-- cliente nombra algo distinto, se ajusta en mapping.chrystal.yaml, nunca en el código del agente. Ver docs/chrystal.md.
--
-- Lo ejecuta PostgreSQL al crear el volumen (docker-entrypoint-initdb.d), en orden alfabético.

CREATE TABLE categorias (
    id      VARCHAR(10) PRIMARY KEY,
    nombre  VARCHAR(60) NOT NULL
);

-- Artículos. Costo y precio en USD; existencia es el total de todos los almacenes. Estatus: 'S' activo, 'N' inactivo.
CREATE TABLE articulos (
    codigo       VARCHAR(15)   PRIMARY KEY,
    descripcion  VARCHAR(120)  NOT NULL,
    id_categoria VARCHAR(10)   REFERENCES categorias (id),
    costo        NUMERIC(18,4) NOT NULL DEFAULT 0,
    precio       NUMERIC(18,4) NOT NULL DEFAULT 0,
    existencia   NUMERIC(18,3) NOT NULL DEFAULT 0,
    activo       CHAR(1)       NOT NULL DEFAULT 'S' CHECK (activo IN ('S', 'N'))
);

CREATE TABLE clientes (
    codigo          VARCHAR(15)   PRIMARY KEY,
    razon_social    VARCHAR(120)  NOT NULL,
    rif             VARCHAR(20)   NOT NULL,
    limite_credito  NUMERIC(18,2) NOT NULL DEFAULT 0,
    saldo           NUMERIC(18,2) NOT NULL DEFAULT 0,
    activo          CHAR(1)       NOT NULL DEFAULT 'S' CHECK (activo IN ('S', 'N'))
);

-- ---- Borradores de pedidos web (lo ÚNICO donde escribe el agente) -------------------------------------------------
CREATE SEQUENCE seq_pedido_web START 1;

CREATE TABLE pedidos_web (
    numero       VARCHAR(20)   PRIMARY KEY,
    id_web       VARCHAR(64)   NOT NULL UNIQUE, -- id del pedido web: impide duplicar al reintentar
    cliente      VARCHAR(15)   NOT NULL REFERENCES clientes (codigo),
    total        NUMERIC(18,2) NOT NULL,
    tasa         NUMERIC(18,4) NOT NULL,
    estado       VARCHAR(12)   NOT NULL DEFAULT 'BORRADOR',
    notas        VARCHAR(500),
    creado       TIMESTAMPTZ   NOT NULL DEFAULT now()
);

CREATE TABLE pedidos_web_items (
    numero       VARCHAR(20)   NOT NULL REFERENCES pedidos_web (numero),
    linea        INTEGER       NOT NULL,
    articulo     VARCHAR(15)   NOT NULL REFERENCES articulos (codigo),
    cantidad     NUMERIC(18,3) NOT NULL,
    precio       NUMERIC(18,4) NOT NULL,
    total_linea  NUMERIC(18,2) NOT NULL,
    PRIMARY KEY (numero, linea)
);

-- ---- Tablas FISCALES de ejemplo: el agente NUNCA debe escribir aquí ------------------------------------------------
CREATE TABLE facturas (
    numero    VARCHAR(20)   PRIMARY KEY,
    cliente   VARCHAR(15)   NOT NULL REFERENCES clientes (codigo),
    fecha     DATE          NOT NULL,
    monto     NUMERIC(18,2) NOT NULL,
    impuesto  NUMERIC(18,2) NOT NULL DEFAULT 0
);

CREATE TABLE factura_items (
    numero       VARCHAR(20)   NOT NULL REFERENCES facturas (numero),
    linea        INTEGER       NOT NULL,
    articulo     VARCHAR(15)   NOT NULL REFERENCES articulos (codigo),
    cantidad     NUMERIC(18,3) NOT NULL,
    precio       NUMERIC(18,4) NOT NULL,
    total_linea  NUMERIC(18,2) NOT NULL,
    PRIMARY KEY (numero, linea)
);

CREATE TABLE cuentas_por_cobrar (
    id       INTEGER       PRIMARY KEY,
    cliente  VARCHAR(15)   NOT NULL REFERENCES clientes (codigo),
    factura  VARCHAR(20)   NOT NULL REFERENCES facturas (numero),
    vence    DATE          NOT NULL,
    saldo    NUMERIC(18,2) NOT NULL
);
