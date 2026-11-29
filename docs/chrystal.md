# Chrystal: adaptador supuesto, NO validado contra un Chrystal real

> ⚠ **Estado: no validado.** No se ha tenido acceso a una base de Chrystal (Cristal) real. Ni el motor de base de
> datos ni los nombres de tablas y columnas de este adaptador son datos confirmados: parten de un **esquema
> supuesto** (el del sandbox de este repositorio) para demostrar que el agente puede conectarse a un ERP con un motor
> SQL distinto a SQL Server, con el mismo contrato y las mismas garantías. **Antes de usarlo con un cliente hay que
> hacer un piloto con su base real** (ver «Pasos para validarlo» más abajo). Mientras tanto, el agente lo avisa en el
> registro cada vez que arranca con `erp.type: chrystal`.

## Qué hace

Igual que con Saint y Odoo: lee productos y clientes y los empuja a la nube (delta por hash, cola `outbox`, servicio de
Windows, actualización automática: todo eso es común) y lleva los pedidos web al ERP **solo como borradores**.

| Dirección | Qué | Cómo |
|---|---|---|
| ERP → nube | Artículos (`articulos`): código → SKU, descripción, categoría (`categorias`), precio, existencia, activo | `SELECT` con el mapeo |
| ERP → nube | Clientes (`clientes`): código, razón social, RIF, límite de crédito, saldo, activo | `SELECT` con el mapeo |
| Nube → ERP | Pedido web → una fila en `pedidos_web` (estado `BORRADOR`) y una por renglón en `pedidos_web_items` | una transacción de `INSERT`; el id del pedido web va en `id_web` (índice único) |

El motor se llama «genérico» porque el adaptador no depende de un ERP concreto: todo lo que cambia entre instalaciones
(tablas, columnas, valores de «activo», correlativo, tablas fiscales) está en `mapping.chrystal.yaml`. Hoy el único
dialecto SQL probado es **PostgreSQL** (`dialect: postgres`); otro motor (MySQL/MariaDB, Firebird...) exigiría añadir y
probar su dialecto (comillas de identificadores, parámetros, correlativo, permisos).

## Probarlo en local (sandbox supuesto)

```
bash scripts/chrystal-sandbox.sh up      # (o powershell -File scripts\chrystal-sandbox.ps1 up)
```

Levanta PostgreSQL 16 en Docker (perfil `chrystal` del `docker-compose.yml`, puerto 15432, base `chrystal_demo`) con un
esquema supuesto en español (`infra/chrystal-sandbox/init/`) y **los mismos datos que los sandboxes de Saint y Odoo**
(311 artículos con 297 activos, 10 categorías, 48 clientes con 2 inactivos). Incluye tablas fiscales de ejemplo
(`facturas`, `factura_items`, `cuentas_por_cobrar`, 3 filas cada una) y el rol restringido `erp_agent`.

- Propietario: `chrystal` / `chrystal_demo_2026` (solo para preparar datos y comprobar). Agente: `erp_agent` /
  `agent_demo_2026`. **Solo desarrollo.**
- `status` cuenta lo que hay; `psql` abre una consola como propietario; `reset` borra el volumen y recarga el seed;
  `down` detiene el contenedor y conserva los datos.
- Variables (opcionales, ver `.env.example`): `CHRYSTAL_HOST_PORT`, `CHRYSTAL_DB_PASSWORD`.

Un agente de ejemplo contra el sandbox:

```yaml
api: { url: http://localhost:3001, api_key: <la clave de tu organización> }
erp:
  type: chrystal
  chrystal:
    dsn: "postgres://erp_agent:agent_demo_2026@localhost:15432/chrystal_demo"
    mapping_file: ../../infra/chrystal-sandbox/mapping.chrystal.yaml
```

## Cero riesgo contable (tres capas)

1. **Lista blanca de sentencias** (`internal/erp/chrystal/guard.go`): toda sentencia de un pedido pasa por ella antes
   de salir hacia la base. Solo `SELECT` (sin `INTO`, sin `FOR UPDATE/SHARE`, sin funciones que escriben o tocan el
   servidor como `nextval`, `setval`, `pg_*`, `dblink`, `lo_*`) e `INSERT INTO "tabla"` en una de las dos tablas del
   borrador, sin `ON CONFLICT`. `UPDATE`, `DELETE`, `TRUNCATE`, `COPY`, `CALL`, `DO`, DDL, varias sentencias y comentarios
   se rechazan. Además, el mapeo no puede apuntar el borrador a una tabla fiscal ni maestra.
2. **El propio PostgreSQL.** El agente debe conectar con un rol que solo pueda leer los datos maestros e insertar en los
   dos borradores (`infra/chrystal-sandbox/init/03-agent-role.sql` es la receta). Al arrancar se comprueba **en vivo**
   (`has_table_privilege`, `pg_roles`, `pg_has_role`): si el rol es superusuario, pertenece a `pg_write_all_data`,
   puede escribir en una tabla fiscal o maestra, o puede modificar o borrar sus propios borradores, el agente **se
   niega a procesar pedidos**, lo dice en el registro («pedidos detenidos») y el motivo llega al panel. La
   sincronización del catálogo sigue.
3. **Pruebas** (`go test ./internal/erp/chrystal`, con el sandbox y `CHRYSTAL_TEST_DSN` / `CHRYSTAL_AGENT_TEST_DSN`):
   la lista blanca rechaza decenas de sentencias vedadas; contra la base real, el rol del agente es rechazado al
   escribir en artículos, clientes, facturas, cuentas por cobrar y en sus propios borradores (update, delete,
   truncate), y no puede crear tablas; el propietario y un rol que pueda actualizar borradores no pasan la
   verificación; una huella (conteo + md5) de las tablas fiscales y maestras es idéntica antes y después de crear
   borradores y de los rechazos. Verificado por mutación (permitir `UPDATE` en la lista blanca, o darle `UPDATE` sobre
   `facturas` al rol, rompe las pruebas).

## Idempotencia y rechazos

- Antes de escribir se busca un borrador con ese `id_web`: si existe, se devuelve su número (`PC0000001`) sin escribir
  nada (reintento tras perder la confirmación). La cabecera y los renglones van en **una sola transacción**.
- Se rechaza de forma **permanente** (el pedido pasa a `error` y el personal lo reintenta desde el panel) si el cliente
  no existe o está inactivo, o si algún SKU no existe o está inactivo (el motivo los lista). Cualquier otro fallo (red,
  base caída) es transitorio y se reintenta en el siguiente ciclo.
- El precio de cada renglón lo fija la API del puente; el agente guarda la cantidad, el precio y el total del renglón.

## Pasos para validarlo con un Chrystal real (pendiente)

1. Averiguar el motor de base de datos y obtener una copia de la base (o un usuario de solo lectura) de un cliente piloto.
   Si no es PostgreSQL, hay que añadir el dialecto (comillas, parámetros, correlativo, comprobación de permisos).
2. Listar las tablas y columnas reales de artículos, existencias, clientes y pedidos, y reescribir
   `mapping.chrystal.yaml`. Si Chrystal guarda la existencia por almacén, decidir si el agente suma o filtra.
3. Confirmar la **moneda** de precios y límites (el puente asume USD) y cómo se registran los pedidos en borrador
   (qué estado los marca como no definitivos y cómo se numeran).
4. Pedir al administrador de Chrystal un rol con los permisos de `03-agent-role.sql` y correr
   `VerifyWriteIsolation` (el agente lo hace al arrancar).
5. Repetir el E2E (`e2e/orders-to-chrystal.spec.ts`, adaptado) y las pruebas de `internal/erp/chrystal` contra esa base.
6. Cuando todo pase, quitar la advertencia de este documento y del registro del agente.

## Límites conocidos

- Solo `dialect: postgres`. Los identificadores del mapeo van en minúsculas (así guarda PostgreSQL lo que no se crea
  entre comillas); una base con mayúsculas en los nombres no se puede mapear tal cual.
- Los nombres de tablas, columnas y valores del sandbox son una suposición: ver el aviso del principio.
- El correlativo del borrador sale de una secuencia de PostgreSQL (`number_sequence`). Si el Chrystal real numera los
  documentos de otra forma, hay que adaptar la generación del número.
- Las existencias son una sola columna (total); no hay detalle por almacén.
