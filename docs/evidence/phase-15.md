# Evidencia: Fase 15 (Validación del SaintAdapter)

Rama `phase-15/saint-validation`. Verificado el 2026-11-30 desde un estado limpio: `bash scripts/saint-sandbox.sh alt-drop` y `alt` (la base alterada `SAINT_ALT` borrada y recreada desde cero), `pnpm db:reset`, `pnpm build` y los sandboxes de Saint, Odoo y Chrystal levantados.

> ⚠ **La validación contra un Saint real NO se hizo y NO se simula.** No se tuvo acceso a una base real de un cliente. Esta fase entrega la **herramienta** que lo hará posible (`erp-agent validate`, variantes de mapeo, `erp-agent dry-run`) y la **guía del piloto** (`docs/saint-pilot.md`). Lo que se demuestra aquí es que la herramienta detecta bien un esquema roto en un sandbox alterado a propósito, no que los nombres de `mapping.saint.yaml` sean los de un Saint real. Sigue pendiente de un cliente piloto; el informe que genere será la evidencia.

## Criterios del Gate 15

| Criterio | Comando | Resultado esperado | Resultado real | Veredicto |
|---|---|---|---|---|
| La herramienta detecta correctamente un esquema con columnas faltantes o renombradas (sandbox alterado) | `bash scripts/saint-sandbox.sh alt` (crea `SAINT_ALT`: 2 columnas y 1 tabla renombradas, 1 columna eliminada) y `erp-agent validate` / `go test ./internal/erp/saint` con `SAINT_AGENT_TEST_DSN` | El mapeo base da NO APTO señalando exactamente lo alterado, con la corrección de lo renombrado; una variante que lo recoge da APTO; la base sana da APTO | Pasa. **Base sana** (`SAINT_DEMO`, login `erp_agent`): **APTO**, 37 comprobaciones correctas, 311 productos (297 activos), 48 clientes (46 activos, 2 sobre su límite), índice único del id web, secuencia y login verificados; la muestra de clientes sale enmascarada (`KIO***.A.`). **`SAINT_ALT` con el mapeo base**: **NO APTO, 4 errores, todos y solo los alterados**: `SAPROD.Precio1` → propone `PrecioDetal` (75 %), `SACLIE.LimiteCred` → `LimiteCredito` (99 %), tabla `SAINSTA` → `SAINSTANCIA` (79 %) y `SAPROD.CodInst` eliminada (sin reemplazo parecido: propone desactivar la categoría); **no** propone `Precio2` por `Precio1` (serie numerada); no lee datos mientras el esquema esté roto. **El borrador generado con `-suggest`** (4 correcciones, ninguna descartada por baja confianza): cargado y validado da **APTO** y lee los 311 productos con las columnas corregidas. **La variante `variants/mapping.saint.alt.yaml`** (`extends:` del base, 3 líneas de cambio): **APTO**. **Login inseguro** (`sa`): NO APTO, «puede escribir fuera de los borradores… sysadmin». **Datos malos**: un filtro que deja la tabla vacía y un `true_when` que no activa ningún producto se reportan como error. Caso hallado durante la prueba: una columna **opcional** inexistente no es un aviso, es un error (la lectura falla con «Invalid column name»); se corrigió y quedó cubierto | ✅ |
| La validación contra una base real queda pendiente de un cliente piloto: se documenta, no se simula | revisión de `docs/saint-validation.md`, `docs/saint-pilot.md`, `docs/STATE.md` y el README del agente | Que el estado «pendiente» aparezca de forma explícita y no haya ningún resultado inventado | Pasa. Las dos guías abren con un aviso de «pendiente de un cliente piloto»; `saint-pilot.md` termina con la lista de evidencia que el piloto debe traer de vuelta (informe, variante, versiones, conteos fiscales antes y después) y qué actualizar al recibirla; esta evidencia, el STATE y el README del agente lo repiten. No hay variantes de versiones reales de Saint: la única variante del repositorio es la del sandbox alterado y así lo dice | ✅ |

## Verificación completa

| Comprobación | Resultado |
|---|---|
| `bash scripts/validate-workflow.sh` | RESULTADO: OK |
| `pnpm build` | código 0 |
| `pnpm lint` / `pnpm format:check` | código 0 / código 0 |
| `pnpm test` | shared-types **162**, web **129**, API **343**, todo en verde (esta fase no toca TypeScript) |
| `pnpm test:db` (RLS) | **88** pasaron, 0 fallos |
| `pnpm test:scripts` | **20** pasaron |
| `go build`, `go vet`, `gofmt -l` en `packages/erp-agent` | código 0 / código 0 / vacío |
| `govulncheck ./...` | No vulnerabilities found |
| `go test -race -count=1 ./...` con los DSN de Saint (incl. `SAINT_ALT`), Odoo y Chrystal | 19 paquetes `ok` |
| gitleaks con la configuración del CI | no leaks found |
| `pnpm e2e` (`apps/web`) | **86 pasaron**, 6 saltadas (las de siempre), 7,4 min |

### Hallazgos corregidos durante el Gate

- **Columna opcional inexistente = error, no aviso:** la primera versión la marcaba como aviso («ese dato no se enviará»), y la prueba contra `SAINT_ALT` mostró que la lectura de productos falla con `Invalid column name 'CodInst'`. Ahora es un error con la salida de desactivarla en una variante (`column: ""`), y el mapeo acepta una columna vacía en los campos opcionales.
- **`Precio2` no es el nuevo nombre de `Precio1`:** la similitud de nombres daba 99 % a las columnas hermanas de una serie numerada y las sugería por encima de `PrecioDetal`. Se excluyen las que solo difieren en el número final.
- **`alt-drop` del sandbox:** el SQL en línea perdía las comillas dentro de `bash -c` (`Invalid column name 'NSAINT_ALT'`) y la base no se borraba; pasó a un archivo (`tools/alt-drop.sql`). Lo descubrió volver a crear la base desde cero.

## Qué se entregó

- **Herramienta de validación (15.1):** `erp-agent validate` (`cmd/erp-agent/validate.go`, `internal/erp/saint/{schema,validate,inspect,report}.go`). Solo lee: metadatos de `INFORMATION_SCHEMA` y los mismos `SELECT` de la sincronización. Comprueba tablas, columnas y tipos del mapeo, filas válidas, activos, duplicados, el índice único del id web, la secuencia, el ancho de las columnas del borrador y los permisos del login; propone renombres con confianza y genera un informe Markdown y JSON (clientes enmascarados). Código de salida 0/1/2.
- **Variantes y prueba en seco (15.2):** `extends:` en el mapeo (`internal/erp/saint/variants.go`, fusión en profundidad, hasta 4 niveles, ciclos rechazados); `-suggest` escribe un borrador de variante con las correcciones de confianza ≥ 70 %; `erp-agent dry-run` lee, calcula huellas y arma los lotes sin enviar ni escribir (base local temporal) y muestra las sentencias que se escribirían para un pedido de ejemplo (`erp.OrderPlanner`, pasadas por la lista blanca) y la verificación del login. Sandbox alterado: `scripts/saint-sandbox.sh|ps1 alt|alt-drop`, `tools/alt-schema.sql`, `variants/mapping.saint.alt.yaml`.
- **Guía del piloto (15.3):** `docs/saint-validation.md` (qué hay y cómo usarlo) y `docs/saint-pilot.md` (checklist por pasos de menor a mayor riesgo, SQL del login con los permisos mínimos y `DENY` fiscales, plan de reversión por escenario, evidencia a traer).
- **Pruebas:** 17 unitarias nuevas del paquete `saint` (esquemas inventados, similitud, variantes, informe), 5 de integración contra el sandbox sano, el login inseguro, el esquema alterado, la variante y datos malos, y 5 del CLI (`dry-run` con el mock sin crear `agent.db`, `validate` con configuración inválida y sin servidor).
- **Decisiones (aplicadas sin preguntar por la autorización del usuario del 2026-11-29):** la herramienta vive en el propio ejecutable del agente (subcomandos `validate` y `dry-run`) para que el comercio no instale nada más; las correcciones se entregan como una variante que extiende al mapeo (no se reescribe el mapeo del usuario); el umbral de confianza para escribir una corrección es 70 %; el informe enmascara a los clientes para poder compartirse, pero el `dry-run` muestra datos reales y lo avisa.
