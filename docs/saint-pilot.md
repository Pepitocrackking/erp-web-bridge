# Guía de piloto: primer comercio con Saint real

> ⚠ **Pendiente de un cliente piloto.** Esta guía está escrita pero **no se ha ejecutado contra un Saint real**: no se tuvo acceso a una
> base. Los nombres de tablas y columnas del mapeo son de mejor esfuerzo (`docs/saint-validation.md`). Este documento no simula un resultado:
> dice qué hacer, con qué permisos y cómo deshacerlo, y qué evidencia hay que traer de vuelta.

El piloto tiene un objetivo: **demostrar con un comercio real que el catálogo sincroniza bien y que un pedido web llega a Saint como borrador sin
tocar nada fiscal.** Se hace en pasos que se pueden detener en cualquiera, de menor a mayor riesgo. Hasta el paso 5 el agente **no escribe nada**
en Saint.

## 0. Antes de empezar

- [ ] El comercio **autorizó por escrito** el piloto y sabe qué se instala y qué se lee (productos, existencias y clientes con su RIF, límite y saldo).
- [ ] Hay una **copia de seguridad reciente** de la base de Saint y se sabe restaurarla.
- [ ] Se hace primero en un **entorno de pruebas** del comercio (una copia restaurada de la base) y solo después en producción.
- [ ] Un administrador de SQL Server del comercio acompaña los pasos 2 y 5.
- [ ] La moneda de los precios y límites de Saint es **USD** (el puente asume dólares y calcula los Bs en la nube). Si no lo es, parar: hay que
      decidir cómo convertir antes de seguir.
- [ ] Se conoce el nombre de la base y de la instancia de SQL Server, y el equipo (Windows) donde correrá el agente tiene salida a internet (HTTPS) y
      acceso al SQL Server. **No se abre ningún puerto de entrada.**

## 1. Login con los permisos mínimos

El agente debe conectarse con un login **propio**, nunca con `sa` ni con el de Saint. Lo crea el administrador de SQL Server; sustituye `<BASE>`,
`<CLAVE>` y los nombres de las tablas por los del mapeo ya validado:

```sql
USE master;
CREATE LOGIN erp_agent WITH PASSWORD = N'<CLAVE-LARGA-Y-PROPIA>', CHECK_POLICY = ON;
GO
USE <BASE>;
CREATE USER erp_agent FOR LOGIN erp_agent;
GO
-- LEE solo lo que sincroniza.
GRANT SELECT ON dbo.SAPROD  TO erp_agent;   -- productos
GRANT SELECT ON dbo.SAINSTA TO erp_agent;   -- categorías (si el mapeo las usa)
GRANT SELECT ON dbo.SACLIE  TO erp_agent;   -- clientes
-- ESCRIBE solo borradores: INSERT (y SELECT, para detectar el reintento) en las dos tablas del borrador y el correlativo.
GRANT SELECT, INSERT ON dbo.SAPEDIDO  TO erp_agent;
GRANT SELECT, INSERT ON dbo.SAITEMPED TO erp_agent;
GRANT UPDATE ON OBJECT::dbo.SQ_SAPEDIDO_WEB TO erp_agent;   -- NEXT VALUE FOR exige UPDATE sobre la secuencia
-- Lo fiscal, vedado de forma explícita (un DENY gana a cualquier GRANT).
DENY SELECT, INSERT, UPDATE, DELETE ON dbo.SAFACT    TO erp_agent;
DENY SELECT, INSERT, UPDATE, DELETE ON dbo.SAITEMFAC TO erp_agent;
DENY SELECT, INSERT, UPDATE, DELETE ON dbo.SAACXC    TO erp_agent;
DENY INSERT, UPDATE, DELETE ON dbo.SAPROD TO erp_agent;
DENY INSERT, UPDATE, DELETE ON dbo.SACLIE TO erp_agent;
-- Un borrador, una vez escrito, no se edita ni se borra desde el agente.
DENY UPDATE, DELETE ON dbo.SAPEDIDO  TO erp_agent;
DENY UPDATE, DELETE ON dbo.SAITEMPED TO erp_agent;
```

El login **no** debe ser miembro de `sysadmin`, `db_owner` ni `db_datawriter`. Las tablas `SAPEDIDO`/`SAITEMPED`/`SQ_SAPEDIDO_WEB` y la columna
única del id web **pueden no existir en tu Saint**: el administrador debe crearlas siguiendo `infra/saint-sandbox/init/01-schema.sql` como referencia
(o apuntar el mapeo a las tablas de pedido o presupuesto del propio Saint, **solo si** se acepta que el agente inserte ahí; ver el paso 5).
Con un login que pueda escribir fuera de los borradores, el agente **se niega** a procesar pedidos.

- [ ] Login creado, con contraseña propia guardada donde corresponda (no en el repositorio ni por correo).
- [ ] `erp-agent validate` (paso 2) no reporta errores de permisos.

## 2. Validar el mapeo (solo lectura)

En el equipo del agente, con `agent.yaml` (DSN del login `erp_agent`, `orders.enabled: false` por ahora):

```
erp-agent validate -config agent.yaml -out informe.md -json informe.json -suggest variante.yaml
```

- [ ] El veredicto es **APTO** o **APTO CON AVISOS** (si hay errores: corregir el mapeo con una variante y repetir; ver `docs/saint-validation.md`).
- [ ] Una persona del comercio **mira la muestra** de productos y clientes y confirma: el SKU es el código que usan, el precio es el de venta en USD
      (no el costo ni otra lista), la existencia es la total, `activo` significa lo que debe, el límite de crédito y el saldo son los de cuentas por cobrar.
- [ ] Los avisos del informe están entendidos y aceptados por escrito (p. ej. productos sin precio, clientes con límite 0).
- [ ] El informe (`informe.md`, con los clientes enmascarados) se **guarda** como evidencia. Es lo que falta para cerrar «validación contra un Saint real».

## 3. Prueba en seco

```
erp-agent dry-run -config agent.yaml
```

- [ ] Los conteos coinciden con lo que el comercio espera (productos activos, clientes).
- [ ] La muestra del JSON es la que se enviaría; **no compartir** esa salida (lleva datos reales).
- [ ] Las sentencias del pedido de ejemplo son solo `SELECT` e `INSERT` en las dos tablas del borrador.

## 4. Solo lectura en producción (catálogo)

Instalar el agente con el **instalador guiado** ([agent-install.md](agent-install.md): un paquete `.zip` y `install.ps1`, que comprueba la API, el ERP y el login restringido ANTES de instalar, cifra la `x-api-key` y la DSN con DPAPI, instala el servicio y espera a que la nube lo vea conectado; los pedidos quedan apagados por defecto) y
comprobar en el panel: el catálogo coincide con Saint, la tasa y los precios en Bs son correctos, y un cambio de precio en Saint aparece en la web en el
siguiente ciclo (por defecto 30 s). **Una semana de observación** antes del paso siguiente es razonable.

- [ ] El catálogo web coincide con Saint (muestra de 20 productos, existencias y precios).
- [ ] El agente sobrevive a un corte de internet y a un reinicio del equipo sin perder datos (la cola está en disco).
- [ ] El panel muestra el agente conectado y la versión.

## 5. Pedidos como borrador (el primer paso que escribe)

Solo con la aprobación explícita del comercio, en el entorno de pruebas primero:

1. `orders.enabled: true`. Al arrancar, el agente verifica en vivo que el login solo puede escribir borradores; si no, **se niega** y lo dice en el panel.
2. El comprador de prueba hace **un** pedido pequeño.
3. Comprobar en Saint: aparece **un** borrador (estado de borrador, número `PW…`) con el cliente, los renglones y el total; **ningún** documento fiscal
   (facturas, cuentas por cobrar) cambió. El administrador compara el conteo de `SAFACT`, `SAITEMFAC` y `SAACXC` antes y después.
4. Reintento: detener la red durante la confirmación y comprobar que no se crea un segundo borrador.
5. El personal del comercio **revisa y procesa** el borrador como cualquier pedido (el puente nunca lo aprueba).

- [ ] Un pedido = un borrador; lo fiscal idéntico; el borrador se ve y se puede procesar en Saint.
- [ ] El total del borrador coincide con el de la web (los impuestos los decide Saint al procesarlo).

## Plan de reversión

En cualquier punto, deshacer es poco traumático porque el agente solo lee y solo inserta borradores:

| Qué | Cómo |
|---|---|
| Detener la sincronización | `erp-agent service stop` (o desinstalar: `erp-agent service uninstall`; no borra configuración ni datos) |
| Quitar el acceso del agente | Desactivar o eliminar el login: `ALTER LOGIN erp_agent DISABLE;` (o `DROP USER`/`DROP LOGIN`) |
| Borrar los borradores que creó el agente | Solo si el comercio lo pide y **antes de que alguien los procese**: los identifica la columna del id web (`NumeroWeb IS NOT NULL`). Se borran los renglones y luego la cabecera, con un administrador y con copia de seguridad: el login del agente **no puede** borrar (DENY) |
| Volver al estado anterior de la base | Restaurar la copia de seguridad del paso 0 (solo en el entorno de pruebas) |
| El catálogo web | Desactivar la organización en el panel, o pausar el agente: la web conserva el último estado válido y los pedidos nuevos quedan pendientes (no se pierden) |
| Un pedido ya procesado por el personal | Se anula en Saint con su flujo normal: el puente no tiene nada que deshacer |

## Qué traer de vuelta (evidencia del piloto)

1. `informe.md` y `informe.json` del paso 2 (veredicto, hallazgos, muestra enmascarada).
2. La variante de mapeo final, si hubo cambios (se añade a `infra/saint-sandbox/variants/` con el nombre de la versión de Saint).
3. La versión exacta de Saint y de SQL Server (el informe trae la de SQL Server).
4. El resultado del paso 5: número del borrador, conteos fiscales antes y después, y cualquier diferencia con el sandbox.
5. Los avisos aceptados y por qué.

Con eso se puede cerrar la fase pendiente: actualizar `mapping.saint.yaml` (o añadir la variante), anotar las diferencias encontradas y marcar el
`SaintAdapter` como validado contra esa versión.

## Qué NO hace el piloto

- No cambia ni borra datos maestros de Saint (productos, clientes, existencias).
- No factura, no aprueba ni cobra: el pedido web llega como borrador y lo procesa una persona.
- No abre puertos en el comercio ni necesita IP pública.
- No valida otros ERP (Odoo y Chrystal tienen sus propias guías: `docs/odoo.md`, `docs/chrystal.md`).
