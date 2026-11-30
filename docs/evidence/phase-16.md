# Evidencia de la Fase 16: despliegue en Vercel

Fecha: 2026-11-30. Rama `phase-16/vercel-deploy`. Producción: API https://erp-web-bridge-api.vercel.app, web https://erp-web-bridge-web.vercel.app, base de datos Supabase en la nube (plan Free, us-east-2). Guía: [../deploy-vercel.md](../deploy-vercel.md).

## Estado limpio

`pnpm install --frozen-lockfile` sin cambios en el lockfile, `pnpm db:reset` (las 17 migraciones y el seed desde cero, incluidas `pg_cron` y `pg_net`), `pnpm build` (3 de 3 tareas), `pnpm lint` y `pnpm format:check` en verde.

## Pruebas (frescas, tras el estado limpio)

| Suite | Resultado |
|---|---|
| shared-types | 162 pasan |
| web (jest) | 129 pasan |
| API | **371 pasan** (23 suites; eran 343: +28 de pool/CA, endpoints internos, almacén de Postgres y dos instancias) |
| RLS y estructura de la base (`pnpm test:db`) | **94 pasan** (eran 88: +6 del planificador y de la tabla de contadores) |
| scripts (`pnpm test:scripts`) | 33 pasan |
| Go (`go vet`, `gofmt`, `go test -race ./...`) | 19 paquetes en verde (sin cambios de Go en la fase) |
| Playwright local (`pnpm e2e`) | **86 pasan**, 6 saltadas (las mismas de siempre) |
| `bash scripts/validate-workflow.sh` | RESULTADO: OK |
| `pnpm audit` | sin vulnerabilidades conocidas |
| gitleaks (126 commits, `.gitleaks.toml`) | **sin hallazgos** |

## Gate 16

| Criterio | Comando / prueba | Resultado | Veredicto |
|---|---|---|---|
| Login, catálogo y un pedido contra la web de Vercel y Supabase en la nube | `scripts/smoke-deployed.mjs` (16 pasos) y `apps/web/e2e-deployed/mobile.spec.ts` en un teléfono emulado (Pixel 7) | 16/16 ✔ y 3/3 pruebas; comprador: login, búsqueda, carrito, «Pedido recibido»; administrador: panel; anónimo: enviado a /login; sin desbordamiento horizontal ni errores de JavaScript | ✔ emulado y ✔ **en un teléfono real con datos móviles (otra red), confirmado por el usuario el 2026-11-30: login con el comprador de pruebas, búsqueda de SMOKE-001, carrito y «Pedido recibido»** |
| Avisos de agente sin conexión y tasa automática sin proceso permanente (solo `pg_cron`); sin doble envío aunque el cron se solape | Escenario en la nube con el agente sin latido, avisos activados, un destinatario ficticio (+1 555 01xx) y la tasa sin prioridad manual; **16 llamadas simultáneas** a `/v1/internal/tick/{notifications,rate}` mientras `pg_cron` seguía disparando | Eventos `agent_offline`: **1**; mensajes en cola: **1** con **1 intento** (la API llegó a la Cloud API de Meta desde Vercel: código 131030, destinatario no autorizado del número de prueba, y quedó `failed` sin reintentar); aviso de caída anotado una vez. Tasa: **una sola fila** `bcv` (928,5454, proveedor bcv.org.ve) pese a las 8 llamadas simultáneas. `pg_cron`: 12 ejecuciones, 12 `succeeded`; `pg_net`: 12 respuestas 200 | ✔ |
| Rate limiting compartido con dos instancias | `test/rate-limit-shared.int.spec.ts` (dos aplicaciones sobre la misma base: alternando pasan 6 y la 7.ª da 429; ráfaga de 30 repartida: pasan exactamente 6; falla si se usa el almacén en memoria) y, en Vercel, 160 peticiones seguidas | Local: 5/5. Vercel: **120 pasan, 40 dan 429**, `Retry-After` 59, contador único de 160 en `private.rate_limit_hits` | ✔ |
| Sin secretos en el repositorio | gitleaks | 126 commits, sin hallazgos | ✔ |
| Sin secretos en el bundle de la web | `apps/web/e2e-deployed/no-secrets-in-bundle.spec.ts`: captura todo el JS/HTML/JSON que descarga el navegador durante el flujo de comprador y administrador | 101 cuerpos (91 de JavaScript, 8,2 MiB): ninguno de los 10 secretos; la URL de Supabase y la clave anon (públicas) sí están incrustadas | ✔ |

## Medidas de la API como función (16.1)

Función de 1,94 MB, compilación de 18 s, primera petición tras desplegar ~0,4 s, primera consulta a la base ~0,9 s y 0,2 s con la instancia caliente. TLS del pooler verificado con la CA incluida en el repositorio (`DATABASE_CA_FILE`), sin `NODE_EXTRA_CA_CERTS`.

## Agente real contra la API pública (16.6)

`erp-agent` (adaptador mock, 20 productos y 5 clientes) con `api.url` = la URL pública: entregó 2 lotes por HTTPS (`duplicado:false`), el ciclo siguiente no envió nada (delta) y el latido y las bitácoras (`sync_logs`) quedaron en la nube.

## Límites conocidos

- El plan Hobby de Vercel es solo no comercial; para un cliente de pago hace falta Pro (ver la guía).
- Las plantillas de WhatsApp siguen en revisión de Meta (PENDING): el aviso real llega hasta la llamada a Meta, no hasta un teléfono.
- No se comprobó si `pg_cron` evita la pausa por inactividad del plan Free de Supabase.
- Hallazgo de interfaz para la Fase 17: el menú del panel recorta «Salir» en pantallas estrechas.
