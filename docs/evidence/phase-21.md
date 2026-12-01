# Evidencia de la Fase 21: limpieza y pequeñas mejoras

Verificado el 2026-12-01 en la rama `phase-21/cleanup`, partiendo de `pnpm db:reset` (migraciones aplicadas desde los archivos sobre una base nueva). La fase se abrió mientras la Fase 19 espera a terceros (Meta, comercio piloto). La 21.3 («repetir último pedido») se difirió al backlog: conviene hacerla cuando el bot funcione con Meta real (la cuenta está restringida) para poder probarla de punta a punta.

## Criterios del Gate

| Criterio | Comando | Resultado esperado | Resultado real | Veredicto |
|---|---|---|---|---|
| `idle.spec.ts` pasa 40 corridas seguidas | `pnpm exec playwright test e2e/idle.spec.ts --repeat-each=40` (en `apps/web`) | 0 fallos | **480 de 480 pasan** (12 tests × 40, 13,7 min). Antes de la corrección, la misma corrida fallaba 7 de 480 y 11 de 320 | OK |
| Un agente instalado con `-encrypt-secrets` arranca como servicio con `agent.yaml` cifrado | `scripts/test-windows-service.ps1` (administrador, UAC aceptado, API local en 3001) | Todas las comprobaciones pasan | **29 OK y «TODO OK»**: instalar sin cifrar avisa de los secretos en texto plano sin mostrarlos y no toca el archivo; `service install -encrypt-secrets` crea el servicio y dice que cifró; el archivo ya no contiene la `x-api-key` y tiene `dpapi:`; `config status` no ve nada «EN TEXTO»; `-selftest` carga la configuración cifrada; el servicio arranca, escribe su log (sin la clave) y llega a la API (latido reciente de `demo-mock`); recuperación, parada y desinstalación bien | OK |
| 21.3 (si se hizo) | — | — | Diferida al backlog (decisión del 2026-12-01); no aplica a esta fase | n/a |

## Qué se encontró y se corrigió

**21.1: la intermitencia de `idle.spec.ts` era una carrera del test, no un fallo del producto.** Con la red registrada en la traza de un fallo se vio que, tras fabricar la cookie de actividad vencida, una *precarga* de Next (`/catalogo?category=…&_rsc=…`) de la pantalla de catálogo (que sigue viva y precarga sus enlaces: `/carrito`, `/pedidos`, `/admin`…) llegaba al proxy primero. El servidor cerraba la sesión y borraba sus cookies (correcto) y la navegación del test llegaba ya sin sesión, a `/login` sin `?motivo=inactividad`. Primer intento descartado: hacer que el proxy no cierre la sesión en las precargas. No es posible, porque Next quita `rsc`, `next-router-prefetch` y `_rsc` antes de que la petición llegue al proxy (comprobado registrando las cabeceras que ve). Se revirtió ese cambio. Corrección: `quiet(page)` (`about:blank`) antes de `setActivity`, para que no haya peticiones de fondo. En el producto no se pierde nada: una pestaña viva cierra por su propio temporizador, con aviso.

**21.2: `erp-agent service install -encrypt-secrets`.** Cifra con DPAPI los secretos de `agent.yaml` **antes** de crear el servicio (idempotente; si el archivo cifrado no carga de vuelta, no se instala nada y el archivo queda intacto). Sin la opción, instalar **avisa** de qué secretos quedaron en texto plano (nombres, nunca valores) y cómo cifrarlos. La lógica de `config encrypt` se extrajo a `loadSecrets`/`rewriteSecrets` y se comparte. Pruebas de Go: `TestEncryptBeforeInstall` (ida y vuelta, idempotencia, fuera de Windows falla claro sin tocar el archivo), `TestPlainSecretsYAviso`, `TestInstallEncryptSecretsConConfigInvalidaNoTocaNada`. Documentado en el README del agente y en `docs/saint-pilot.md`.

**Intermitencia de `cart.spec.ts` (aparecida en el Gate, ya existía; el código de la web no cambió en esta fase).** El E2E completo dio 1 fallo (`un pedido que supera el límite de crédito…`); al repetirlo 25 veces, 9 de 125 fallaban. Causa: el clic en «Agregar» llegaba cuando la página recién cargada por la búsqueda terminaba de hidratar; React devolvía el campo controlado de cantidad a «1» entre el `fill` y el clic, se agregaba 1 en vez de 10 y el test esperaba el aviso de «10 × …» (el snapshot del fallo mostraba el campo en «1» y «Carrito (1)»). Corrección: `addToCart` espera a que `catalog-live` pase a «live» (efecto del cliente) antes de escribir la cantidad. 200 de 200 en 40 repeticiones.

## Verificación completa

| Comando | Resultado |
|---|---|
| `pnpm db:reset` | todas las migraciones desde los archivos |
| `bash scripts/validate-workflow.sh` | OK |
| `pnpm format:check` y `pnpm lint` | sin avisos ni errores |
| `pnpm build` | 3 tareas, todo bien |
| `pnpm test` | shared-types 163, web 297, API 654, todo pasa |
| `pnpm test:db` | 126 de 126 |
| `pnpm test:scripts` | 50 de 50 |
| `go vet`, `gofmt -l`, `go test -race ./...` (en `packages/erp-agent`) | sin cambios de formato, 20 paquetes ok |
| `pnpm exec playwright test` (en `apps/web`, tras `pnpm db:reset`) | **137 pasan, 6 saltadas, 0 fallan** (código de salida 0) |
| `pnpm exec playwright test e2e/cart.spec.ts --repeat-each=40` | 200 de 200 |
| `scripts/test-windows-service.ps1` (administrador) | 29 OK, «TODO OK» |

`pnpm build`, `lint` y `test` se resolvieron en parte desde la caché de Turborepo (3 de 4 tareas): sus entradas no cambiaron, porque esta fase solo toca pruebas E2E, el agente de Go, scripts y documentación; el código de `apps/web` y `apps/api` es idéntico al de `main`.

## Sin credenciales en el repositorio

Revisión del diff `main...HEAD`: solo código de prueba, documentación y el script del servicio (que usa la clave de desarrollo `erp_dev_demo_mock_key` del seed local, ya existente). El CI corre gitleaks sobre todo el historial.
