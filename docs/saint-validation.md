# Validar el SaintAdapter contra una base real

> ⚠ **Estado: la validación contra un Saint real está PENDIENTE.** Los nombres de tablas y columnas de `mapping.saint.yaml`
> son de mejor esfuerzo y solo se han probado contra el sandbox de este repositorio. Esta fase entrega la **herramienta**
> para validarlos y la guía del piloto (`docs/saint-pilot.md`); no hay ningún resultado contra una base real porque no se ha
> tenido acceso a una. Cuando un cliente piloto la ejecute, su informe es la evidencia que falta.

## Qué hay

| Herramienta | Para qué | Escribe algo |
|---|---|---|
| `erp-agent validate` | Compara el mapeo con la base real y genera un informe (esquema, tipos, datos, índice único, secuencia, permisos del login). Propone correcciones. | **No.** Solo metadatos del esquema, conteos y los mismos `SELECT` de la sincronización |
| `erp-agent dry-run` | Hace el primer ciclo del agente (leer, huellas, lotes) y muestra lo que se enviaría y las sentencias que se escribirían para un pedido de ejemplo | **No.** No llama a la API, no escribe en el ERP y usa una base local temporal |
| Variantes de mapeo (`extends:`) | Un mapeo por versión o instalación sin copiar el archivo entero | — |
| Sandbox alterado (`saint-sandbox.sh alt`) | Probar la herramienta con renombres y columnas faltantes | Solo en el sandbox |

## `erp-agent validate`

```
erp-agent validate -config agent.yaml -out informe.md -json informe.json -suggest variante.yaml
```

Lee `erp.saint.dsn` y `erp.saint.mapping_file` de `agent.yaml` (`-mapping` valida otro archivo o una variante). Qué comprueba:

1. **Tablas y columnas** que el mapeo usa (productos, clientes, tablas auxiliares y las dos del borrador): que existan y tengan un
   tipo razonable (precio y existencia numéricos, códigos en texto...). Si falta una, busca nombres parecidos entre lo que el mapeo
   no usa (`Precio1` → `PrecioDetal`; una tabla `SAINSTA` → `SAINSTANCIA`) y propone la corrección, con su porcentaje de confianza.
   No propone `Precio2` por `Precio1`: dos columnas de la misma serie no son un renombre.
2. **Datos** (si el esquema está bien): cuántas filas hay y cuántas sirven para la API (SKU o nombre vacío, precio inválido...),
   cuántos productos y clientes están activos, precios en cero, clientes sobre su límite, SKU o códigos repetidos (error), y una
   muestra (los clientes van enmascarados: `KIO***.A.`).
3. **El borrador de pedidos**: que `NumeroWeb` (o la columna mapeada como `web_id`) tenga un índice **único** (si no, reintentar un pedido
   podría duplicar el borrador), que exista la secuencia del correlativo, y que las columnas tengan ancho para el UUID (36) y el número.
4. **Permisos del login**: la misma verificación en vivo que hace el agente al arrancar (no puede escribir fuera de los borradores).

Cada hallazgo es `ok`, `info`, `aviso` o `error`. Veredicto: **APTO**, **APTO CON AVISOS** o **NO APTO** (hay errores). Código de salida:
0 apto, 1 no apto, 2 no se pudo ejecutar (configuración, conexión).

Una columna **opcional** que no existe (la categoría) es un **error**, no un aviso: mientras el mapeo la nombre, el agente la consulta y
la lectura falla. La salida es corregirla o desactivarla en una variante con `column: ""`.

### Borrador de variante

`-suggest variante.yaml` escribe un archivo que **extiende** al mapeo actual y cambia solo las correcciones de confianza **≥ 70 %**.
Las de menor confianza se listan como «sin aplicar» para revisarlas a mano. Revísalo, valídalo (`validate -mapping variante.yaml`) y,
si queda apto, úsalo como `erp.saint.mapping_file`.

## Variantes de mapeo

```yaml
# variante.yaml
extends: ../mapping.saint.yaml        # ruta relativa al archivo de la variante (o absoluta)
product:
  fields:
    price_usd: { column: PrecioDetal }   # solo lo que cambia
    category: { column: "" }             # desactiva un dato opcional (categoría o notas del pedido)
```

Se combina en profundidad (los mapas se fusionan clave a clave; cualquier otro valor reemplaza al del padre), puede encadenarse hasta
4 niveles y un ciclo da error. Un `agent.yaml` apunta a la variante igual que a cualquier mapeo. Ejemplo validado contra el sandbox
alterado: `infra/saint-sandbox/variants/mapping.saint.alt.yaml`. **No hay variantes de versiones reales de Saint**: se escribirán cuando
haya una base real contra la que validarlas.

## `erp-agent dry-run`

```
erp-agent dry-run -config agent.yaml -limit 3
```

Muestra: cuántos productos y clientes leyó y en cuántos lotes, una muestra del JSON exacto que se enviaría, las sentencias SQL que se
escribirían para un pedido de ejemplo (ya pasadas por la lista blanca) y el resultado de la verificación del login. **La muestra
contiene datos reales del comercio: no la compartas sin revisarla.**

## Probarlo con el sandbox alterado

```
bash scripts/saint-sandbox.sh alt        # crea SAINT_ALT (copia con 2 columnas y 1 tabla renombradas y 1 columna faltante)
```

Con un `agent.yaml` cuyo DSN apunte a `database=SAINT_ALT`:

| Mapeo | Resultado |
|---|---|
| `mapping.saint.yaml` (base) | **NO APTO**, 4 errores: `Precio1` → `PrecioDetal`, `LimiteCred` → `LimiteCredito`, tabla `SAINSTA` → `SAINSTANCIA` (con corrección propuesta) y `CodInst` faltante (propone desactivar la categoría) |
| el borrador que genera `-suggest` | **APTO**; los 311 productos se leen con las columnas corregidas |
| `variants/mapping.saint.alt.yaml` | **APTO** |

`bash scripts/saint-sandbox.sh alt-drop` borra la base alterada. Las pruebas automáticas (`go test ./internal/erp/saint`, con `SAINT_AGENT_TEST_DSN`
y `SAINT_TEST_DSN`) cubren estos casos y un login inseguro (`sa`).

## Límites

- Solo SQL Server (Saint). La herramienta no valida Odoo ni Chrystal.
- Las sugerencias de renombre son heurísticas (parecido del nombre y del tipo): siempre se revisan a mano.
- No detecta columnas que existen, tienen el tipo correcto y significan otra cosa (p. ej. un precio que no es el de venta en USD). Eso lo
  confirma una persona con la muestra y el checklist de `docs/saint-pilot.md`.
- No prueba la escritura real del borrador: el piloto lo hace en un entorno de pruebas del cliente, con el plan de reversión.
