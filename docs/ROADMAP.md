# ROADMAP: erp-web-bridge

Fuente de verdad del avance. Las skills `next-task` y `phase-gate` leen y actualizan este archivo.

**Formato (no cambiar, lo parsean las skills):**
- Cada fase es un encabezado `## Fase N: nombre`.
- Cada tarea es `- [ ] **N.M** descripción` y se marca `- [x]` solo cuando su verificación pasó.
- Cada fase termina con `### Gate N`: los criterios que `phase-gate` comprueba con evidencia fresca antes de abrir el PR.
- Rama de cada fase: `phase-N/<slug>`.

**Alcance MVP:** fases 0 a 8. **v1:** fases 9 a 15 (el antiguo backlog v1). Lo que queda fuera está en el [Backlog posterior](#backlog-posterior).

---

## Fase 0: Bootstrap y flujo de trabajo
Rama: `phase-0/bootstrap`

- [x] **0.1** Repo público `Pepitocrackking/erp-web-bridge` con `main`, README, `.gitignore` y `.gitattributes`.
- [x] **0.2** Manual del proyecto copiado a `docs/manual-proyecto-1.md`.
- [x] **0.3** `CLAUDE.md` con decisiones, flujo de trabajo e importación de `docs/STATE.md`.
- [x] **0.4** `docs/ROADMAP.md` y `docs/STATE.md`.
- [x] **0.5** Skills `next-task`, `phase-gate`, `guardar-estado` y `retomar` en `.claude/skills/`.
- [x] **0.6** Plantilla de PR y script `scripts/validate-workflow.sh` que valida skills, ROADMAP y STATE.

### Gate 0
- [x] `bash scripts/validate-workflow.sh` termina con código 0.
- [x] Las 4 skills tienen frontmatter válido (`name` igual al nombre de su carpeta y `description` no vacía).
- [x] PR de `phase-0/bootstrap` abierto contra `main` con la evidencia en el cuerpo (PR #1).
- [ ] Tras el merge, en una sesión nueva `/retomar` aparece como skill disponible (lo confirma el usuario).

---

## Fase 1: Sandbox de Saint en Docker
Rama: `phase-1/saint-sandbox`

Objetivo: un SQL Server en contenedor con las tablas básicas de Saint y datos realistas, para desarrollar y probar el `SaintAdapter` sin un Saint real.

- [x] **1.1** `docker-compose.yml` con SQL Server 2022, healthcheck, volumen y `.env.example` (sin contraseñas reales).
- [x] **1.2** Script de esquema `infra/saint-sandbox/init/01-schema.sql`: base `SAINT_DEMO` con `SAPROD` (código, descripción, categoría, costo, precios 1 a 3, existencia, activo), `SAEXIS` (existencia por depósito), `SADEPO`, `SAINSTA` y `SACLIE` (código, nombre, RIF, límite de crédito, saldo).
- [x] **1.3** Seed determinista `02-seed.sql`: al menos 300 productos en 8 o más categorías, 3 depósitos y 40 o más clientes con límite y saldo. Datos de una distribuidora venezolana verosímil.
- [x] **1.4** `infra/saint-sandbox/mapping.saint.yaml`: mapeo configurable de columnas de Saint a campos canónicos (`sku`, `name`, `category`, `cost_usd`, `price_usd`, `stock`, `active`).
- [x] **1.5** Scripts `scripts/saint-sandbox.sh` y `.ps1` con `up`, `reset` y `mutate` (cambia precio y stock de productos concretos para simular actividad del ERP).
- [x] **1.6** `docs/saint-sandbox.md`: cómo levantarlo, qué tablas hay y la advertencia de que el esquema es de mejor esfuerzo y debe validarse contra una base real.

### Gate 1
- [x] Desde cero (`down -v` y luego `up`) el contenedor queda `healthy` en menos de 90 s.
- [x] Consultas reales devuelven: al menos 300 filas en `SAPROD`, 3 en `SADEPO`, al menos 40 en `SACLIE`, y `SAEXIS` consistente con la suma de existencias de `SAPROD`.
- [x] `mutate` cambia las filas esperadas y `reset` restaura el estado original (se comprueba con un checksum de la tabla).
- [x] Volver a ejecutar el init no duplica datos (idempotencia).

---

## Fase 2: Monorepo y CI
Rama: `phase-2/monorepo-ci`

- [x] **2.1** Workspace `pnpm` con Turborepo: `apps/web`, `apps/api`, `packages/shared-types`.
- [x] **2.2** Módulo Go en `packages/erp-agent` con estructura base (`cmd/`, `internal/`).
- [x] **2.3** `shared-types`: contratos DTO (producto, cliente, pedido, lote de sincronización) con validación Zod.
- [x] **2.4** GitHub Actions: lint, test y build de TypeScript y de Go en cada PR.
- [x] **2.5** Lint y formato configurados (ESLint/Prettier y `golangci-lint` o `go vet`).

### Gate 2
- [x] `pnpm install && pnpm build && pnpm test` terminan en verde desde un clon limpio.
- [x] `go build ./... && go test ./...` en verde.
- [x] El workflow de CI queda en verde en el propio PR.

---

## Fase 3: Base de datos y multi-tenant
Rama: `phase-3/database`

- [x] **3.1** Supabase local con el CLI; migraciones en `supabase/migrations/`.
- [x] **3.2** Esquema del manual más las correcciones: `org_members` y roles, `price_lists` y precios por lista, historial `exchange_rates`, imágenes y descripción de producto, estados completos del pedido.
- [x] **3.3** Políticas RLS por `org_id` en todas las tablas.
- [x] **3.4** Pruebas automáticas de RLS: el tenant A no puede leer ni escribir datos del tenant B.
- [x] **3.5** Seed de dos organizaciones de prueba.

### Gate 3
- [x] Las migraciones se aplican desde cero sin errores.
- [x] Las pruebas de RLS pasan, incluidos los casos negativos.
- [x] Re-aplicar el seed no duplica datos.

---

## Fase 4: API (NestJS)
Rama: `phase-4/api`

- [x] **4.1** Autenticación de agentes por `x-api-key` (comparación contra hash) y JWT para usuarios.
- [x] **4.2** `POST /v1/sync/products`: upsert masivo por `(org_id, erp_sku)`, con desactivación de productos ausentes en una reconciliación completa.
- [x] **4.3** `POST /v1/sync/customers`: clientes con límite de crédito y deuda.
- [x] **4.4** `sync_logs` en cada sincronización y endpoint de `heartbeat` del agente.
- [x] **4.5** Tasa de cambio manual: endpoints para fijarla y consultarla, con historial.
- [x] **4.6** Pedidos: creación con validación de límite de crédito, `GET /v1/orders/pending` para el agente y confirmación idempotente.
- [x] **4.7** Rate limiting, validación estricta de entrada y documentación OpenAPI.

### Gate 4
- [x] Pruebas de integración contra un Postgres real (no mocks) en verde.
- [x] Ingesta de 5.000 productos medida y registrada en la evidencia.
- [x] Una API key de la organización A no puede escribir en la B.
- [x] Confirmar dos veces el mismo pedido no lo duplica.

---

## Fase 5: Agente Go
Rama: `phase-5/agent`

- [x] **5.1** Interfaz `ERPAdapter` y modelo canónico.
- [x] **5.2** `MockAdapter` con datos y mutaciones deterministas.
- [x] **5.3** `SaintAdapter` contra el sandbox, usando el mapeo configurable.
- [x] **5.4** Almacén SQLite de hashes y delta sync SHA256 de `sku + precio + stock + nombre`.
- [x] **5.5** Reconciliación completa periódica para detectar productos eliminados o desactivados.
- [x] **5.6** Cliente HTTPS con reintentos con backoff, cola local y tolerancia a la caída de red o de luz.
- [x] **5.7** Configuración por archivo, logs estructurados y `heartbeat`.

### Gate 5
- [x] E2E real: sandbox, agente, API, base de datos con 300 o más productos sincronizados y conteos iguales.
- [x] Se muta 1 producto: el agente envía exactamente 1 registro (se comprueba en `sync_logs`).
- [x] Se corta la red con el agente corriendo: no pierde datos y se pone al día al volver.
- [x] Pruebas unitarias del hash y del diff en verde.

---

## Fase 6: Web (catálogo, carrito y panel)
Rama: `phase-6/web`

- [x] **6.1** Catálogo B2B con búsqueda, categorías y precios en USD y Bs según la tasa vigente.
- [x] **6.2** Login de cliente B2B con aprobación por el admin.
- [x] **6.3** Carrito y checkout con validación de límite de crédito.
- [x] **6.4** Panel admin: tasa de cambio, clientes, pedidos y estado de sincronización en tiempo real (Supabase Realtime).
- [x] **6.5** "Entrar como Administrador Demo" en 1 clic.
- [x] **6.6** Simulador de ERP: tabla editable de inventario que dispara una sincronización real.
- [x] **6.7** PWA instalable con catálogo en caché.

### Gate 6
- [x] E2E con Playwright en verde: demo, edición en el simulador, el catálogo cambia en vivo.
- [x] Un pedido que supera el límite de crédito es rechazado.
- [x] Lighthouse PWA válido.

---

## Fase 7: Pedidos hacia el ERP
Rama: `phase-7/orders-to-erp`

- [x] **7.1** El agente consulta los pedidos pendientes y los escribe en el sandbox solo como borrador.
- [x] **7.2** Confirmación a la API con la referencia del ERP; estados `pending_sync`, `synced_to_erp`, `error`, con reintento.
- [x] **7.3** Garantía de cero riesgo contable: prueba automática que falla si el agente escribe en tablas fiscales.
- [x] **7.4** El panel muestra el estado del pedido y el motivo de cualquier error.

### Gate 7
- [x] E2E real: pedido en la web, borrador en el sandbox, estado `synced_to_erp` en el panel.
- [x] La prueba de no escritura fiscal pasa.
- [x] Reintentar un pedido no crea un borrador duplicado.

---

## Fase 8: Endurecimiento y portafolio
Rama: `phase-8/portfolio`

- [x] **8.1** Instalador del agente como servicio de Windows.
- [x] **8.2** Alertas de "agente sin conexión" en el panel.
- [x] **8.3** README final con diagrama de arquitectura, capturas y guion de demo.
- [x] **8.4** Despliegue de web y API, con Supabase en la nube.
- [x] **8.5** Revisión de seguridad (claves, RLS, dependencias) y `LICENSE`.
- [x] **8.6** Comando único `demo` que levanta todo desde un clon limpio.

### Gate 8
- [x] Desde un clon limpio, el comando `demo` levanta el sistema y el flujo completo funciona.
- [x] El servicio de Windows se instala, arranca y se desinstala (probado).
- [x] No hay secretos en el historial (escaneo).

---

## Fase 9: Tasa BCV automática
Rama: `phase-9/bcv-rate`

- [x] **9.1** Servicio de la API que obtiene la tasa oficial de bcv.org.ve (fuente primaria) y de una API pública de respaldo (secundaria), con tiempos de espera, validación de rango y pruebas contra servidores simulados (HTML real guardado como fixture).
- [x] **9.2** Tarea programada por organización (activable y con hora configurable) que registra la tasa con `source = 'bcv'` solo si cambió; la tasa manual sigue mandando si es más reciente que la última automática y la organización lo pide.
- [x] **9.3** Respaldo y alertas: si ambas fuentes fallan se conserva la última tasa y el panel avisa; si la tasa cambia más de un umbral entre lecturas se descarta y se avisa.
- [x] **9.4** Panel: interruptor «Tasa automática (BCV)», fuente y hora de la última tasa, botón «Actualizar ahora» y respaldo manual intacto.

### Gate 9
- [x] Con las fuentes simuladas: la tasa se actualiza, cae a la secundaria, cae a la manual y el panel lo refleja.
- [x] Una lectura absurda (fuera de rango o salto > umbral) no se aplica.
- [x] Prueba real de red contra bcv.org.ve (informativa: se documenta el resultado, no bloquea).

---

## Fase 10: Precios escalonados y listas de precios
Rama: `phase-10/tiered-pricing`

- [x] **10.1** Modelo: tramos de precio por volumen (`product_price_tiers`) y asignación de lista a cliente, con RLS y pruebas.
- [x] **10.2** Motor de precios único en `shared-types` (lista del cliente + tramo por cantidad) usado por la API como autoridad.
- [x] **10.3** El carrito y la creación de pedidos cotizan con el motor; el pedido guarda el precio aplicado por línea.
- [x] **10.4** Panel: gestión de listas, tramos y asignación de listas a clientes.
- [x] **10.5** Catálogo y carrito muestran el precio por tramo y cuánto falta para el siguiente.

### Gate 10
- [x] E2E: dos clientes con listas distintas ven y pagan precios distintos; un tramo de volumen cambia el total.
- [x] La API recalcula y rechaza un precio manipulado desde el cliente.
- [x] RLS: un cliente no ve listas ni tramos ajenos.

---

## Fase 11: Actualización automática del agente
Rama: `phase-11/agent-autoupdate`

- [x] **11.1** La API publica el manifiesto de versión del agente (versión, URL, SHA-256, firma).
- [x] **11.2** El agente comprueba el manifiesto, descarga, verifica hash y firma, y deja el binario nuevo preparado.
- [x] **11.3** Intercambio seguro del binario por el servicio de Windows, con reversión si la versión nueva no arranca.
- [x] **11.4** Panel: versión del agente de cada organización y aviso de desactualizado.

### Gate 11
- [x] Actualización real v1 a v2 con el servicio de Windows, sin perder la cola `outbox`.
- [x] Un binario con hash o firma erróneos se rechaza.
- [x] Una versión que no arranca revierte sola.

---

## Fase 12: OdooAdapter
Rama: `phase-12/odoo-adapter`

- [x] **12.1** Sandbox de Odoo Community en Docker con datos equivalentes a los de Saint.
- [x] **12.2** `erp/odoo`: lectura de productos, existencias y clientes por JSON-RPC, con mapeo configurable.
- [x] **12.3** Escritura de pedidos solo como presupuestos en borrador (`sale.order` en `draft`), con la misma lista blanca y aislamiento que Saint.
- [x] **12.4** Configuración (`erp.type: odoo`) y documentación.

### Gate 12
- [x] E2E: catálogo sincronizado desde Odoo y pedido web convertido en presupuesto borrador; ningún documento confirmado ni factura.
- [x] Las pruebas de aislamiento de escritura pasan también para Odoo.

---

## Fase 13: ChrystalAdapter
Rama: `phase-13/chrystal-adapter`

- [x] **13.1** Sandbox supuesto de Chrystal en Docker (motor SQL genérico) y mapeo configurable.
- [x] **13.2** `erp/chrystal`: lectura de productos, existencias y clientes.
- [x] **13.3** Escritura de pedidos solo como borradores, con lista blanca.
- [x] **13.4** Documentación marcando el adaptador como **no validado contra Chrystal real**.

### Gate 13
- [x] E2E contra el sandbox supuesto: sincronización y pedido borrador.
- [x] Las pruebas de aislamiento de escritura pasan.

---

## Fase 14: Notificaciones por WhatsApp
Rama: `phase-14/whatsapp`

- [x] **14.1** Puerto `Notifier` con proveedor WhatsApp Cloud API de Meta, plantillas y simulador local para pruebas.
- [x] **14.2** Eventos: pedido recibido, enviado al ERP, rechazado, acceso aprobado y agente sin conexión.
- [x] **14.3** Preferencias: teléfono del cliente con consentimiento y destinatarios del personal; cola con reintentos.
- [x] **14.4** Panel: configuración, plantillas y registro de envíos.

### Gate 14
- [x] E2E con el simulador: cada evento genera su mensaje una sola vez, sin consentimiento no se envía.
- [x] No hay credenciales en el repositorio.

---

## Fase 15: Validación del SaintAdapter
Rama: `phase-15/saint-validation`

- [x] **15.1** Herramienta de descubrimiento de esquema de solo lectura que compara una base Saint real con el mapeo y genera un informe.
- [x] **15.2** Variantes de mapeo por versión de Saint y modo de prueba en seco (dry-run) del agente.
- [x] **15.3** Guía de piloto: checklist, permisos mínimos del login y plan de reversión.

### Gate 15
- [x] La herramienta detecta correctamente un esquema con columnas faltantes o renombradas (sandbox alterado).
- [x] La validación contra una base real queda pendiente de un cliente piloto: se documenta, no se simula.

---

## Backlog v2 (fases 16 a 19)

Decidido el 2026-11-30 con el usuario: el servicio se despliega en **Vercel**, el bot de WhatsApp es un producto aparte, y lo que depende de terceros (un Saint real, la verificación de negocio en Meta) va al final. Orden: 16 despliegue, 17 pulido de la web, 18 pedir por WhatsApp, 19 piloto y producción.

## Fase 16: Despliegue en Vercel
Rama: `phase-16/vercel-deploy`

Contexto: la web (Next.js) es nativa de Vercel. La API (NestJS) también puede correr allí como función, **pero tiene 3 temporizadores internos con `setInterval`** (`agent-alerts.service.ts`, `rate-auto.service.ts`, `notifications.service.ts`) que no sobreviven en funciones sin servidor, y su rate limiting es en memoria (por instancia). Los cron de Vercel en el plan gratis son como máximo **diarios**: no sirven para el ritmo de 10 a 60 s. Por eso los temporizadores se mueven a endpoints internos y los dispara **`pg_cron` + `pg_net` de Supabase** (gratis, cada minuto). Primero un spike para confirmar que la API cabe.

- [x] **16.1** Spike de la API como función de Vercel (Node, Fluid compute): handler, tamaño, arranque en frío, pool de `pg` pequeño por instancia contra el pooler de Supabase (puerto 6543), `NODE_EXTRA_CA_CERTS` y TLS verificado. Decisión anotada: si no cabe, API en un host con proceso permanente (Render, Fly, Railway, Cloud Run) y solo la web en Vercel.
  - **Resultado (2026-11-30): la API cabe en Vercel.** Proyecto `erp-web-bridge-api` (Root Directory `apps/api`, Node 24, región iad1) en https://erp-web-bridge-api.vercel.app. Función de 1,94 MB, build de 18 s, primera petición tras desplegar ~0,4 s, primera consulta a la base ~0,9 s y 0,2 s con la instancia caliente. TLS del pooler verificado con la CA del repositorio (`DATABASE_CA_FILE=certs/supabase-root-2021-ca.crt`, sin `NODE_EXTRA_CA_CERTS`); `DATABASE_POOL_MAX=2`. Probado desplegado: `/health`, 401 sin sesión, login ES256 + `exchange-rate/auto` y `notifications/status`, 401 con clave de agente falsa. **La protección de despliegues (`ssoProtection`) se desactivó**: la API tiene su propia autenticación y la usan agentes y navegadores. Los 3 temporizadores siguen apagados en Vercel (`BCV_SCHEDULER=false`, `WHATSAPP_SCHEDULER=false`, sin `NOTIFY_WEBHOOK_URL`): los cubre 16.2.
- [x] **16.2** Los 3 temporizadores pasan a endpoints internos `POST /v1/internal/tick/{rate|alerts|notifications}` protegidos con un secreto de cabecera (comparación en tiempo constante, 404 sin él), idempotentes y seguros ante ejecuciones solapadas (ya reclaman filas con `FOR UPDATE SKIP LOCKED` o columnas atómicas: verificar). El `setInterval` se conserva cuando `*_SCHEDULER=true` (Docker y local).
  - **Hecho así (2026-11-30):** `apps/api/src/internal/` (módulo, controlador y guardia `InternalTickGuard`), configuración `INTERNAL_TICK_SECRET` (32 caracteres o más; si no, apagado). Cabecera `x-internal-secret`; 404 sin secreto configurado, sin cabecera o con otra distinta (SHA-256 de ambos + `timingSafeEqual`); sin rate limit por IP; fuera de `/docs`. Los tres `tick()` ya eran idempotentes (reclaman con UPDATE atómico o `FOR UPDATE SKIP LOCKED`; pruebas de solapamiento en sus suites) y ahora se prueba también por HTTP con 6 disparos simultáneos. `pg_cron` admite intervalos en segundos (`'10 seconds'`), así que los avisos de WhatsApp pueden seguir cada 10 s. Pruebas: API 358.
- [x] **16.3** Programar esos endpoints con `pg_cron` + `pg_net` en una migración de Supabase (cada minuto; el secreto va en Vault o en una configuración de la base, nunca en el repositorio). Prueba: los avisos de «agente sin conexión» y la tasa automática salen sin ningún proceso permanente.
  - **Hecho así (2026-11-30):** migración `20261130000100_internal_tick_cron.sql` (`pg_cron` en `pg_catalog`, `pg_net` en `extensions`, función `private.call_internal_tick(job)`: SECURITY DEFINER, `search_path` vacío, solo `rate|alerts|notifications`, sin permisos para ningún rol de la API, no hace nada si faltan los secretos). Trabajos `erp-tick-rate` y `erp-tick-alerts` cada minuto y `erp-tick-notifications` cada 10 s. El secreto y la URL viven en **Vault** (`internal_tick_secret`, `internal_api_url`); `scripts/setup-tick.mjs` los genera y carga (Vercel + Vault) sin imprimirlos. Aplicada también a la nube (y registrada en `schema_migrations`). Probado: en local, `pg_cron` → API: 9 respuestas 200 en 75 s; en la nube, 12 respuestas 200 desde Vercel, 404 sin cabecera o con una falsa, y la pasada de la tasa corrió sola (leyó bcv.org.ve; `manual_priority` porque hay una tasa manual de hoy). RLS: 92 pruebas (4 nuevas).
- [x] **16.4** Rate limiting compartido entre instancias (tabla en Postgres con ventana deslizante o contador atómico; el `ThrottlerGuard` en memoria no limita nada en serverless). Mantener los mismos límites y grupos (`default`, `sync`, `strict`).
  - **Hecho así (2026-11-30):** `RATE_LIMIT_STORE=postgres` activa `PostgresThrottlerStorage` (`apps/api/src/common/postgres-throttler.storage.ts`): un UPSERT atómico de ventana fija por clave en `private.rate_limit_hits` (migración `20261130000200_rate_limits.sql`: RLS activado, sin permisos para roles de la API REST, limpieza con `pg_cron` cada 5 min). Mismos grupos y límites (`default`, `sync`, `strict`); `memory` sigue siendo el valor por defecto (Docker y local). Si la base falla, deja pasar y avisa en el registro (una vez por minuto). Pruebas: toda la suite de `rate-limit.int.spec.ts` corre con los dos almacenes; `rate-limit-shared.int.spec.ts` levanta **dos instancias** y comprueba que el límite es global (alternando pasan 6 y la 7.ª da 429; ráfaga de 30 repartida: pasan exactamente 6), y que fallaría con el almacén en memoria. En Vercel: 160 peticiones seguidas → 120 pasan y 40 dan 429, con un contador de 160 en Postgres. API 371 pruebas, RLS 94. `scripts/vercel-env.mjs` fija variables de Vercel sin imprimirlas.
- [x] **16.5** Web en Vercel: proyecto, `NEXT_PUBLIC_*` en el build, `API_URL`, `DEMO_MODE=false`, dominio de `vercel.app`; en Supabase, **Auth → URL Configuration** con ese dominio (por la Management API `PATCH /config/auth`). Secretos solo en las variables de Vercel (vía `vercel env`, con `scripts/run-with-secrets.mjs`).
  - **Hecho así (2026-11-30):** proyecto `erp-web-bridge-web` (Root Directory `apps/web`, Next.js, Node 24, sin protección de despliegues) en https://erp-web-bridge-web.vercel.app; `apps/web/vercel.json` compila el monorepo con Turborepo (`--filter=@erp-web-bridge/web...`). Variables de producción por `scripts/vercel-env.mjs`: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `API_URL=https://erp-web-bridge-api.vercel.app`, `DEMO_MODE=false`. Supabase Auth: `site_url` = la web y `uri_allow_list` con `https://erp-web-bridge-web.vercel.app/**` (la API de gestión tarda unos segundos en reflejarlo). `scripts/vercel-deploy.mjs` crea el proyecto si falta y despliega sin depender de `.vercel/`. Comprobado: /, /login, /registro, /offline, manifiesto y `sw.js` 200; /catalogo y /admin redirigen a /login; cabeceras de seguridad presentes; sin «Administrador Demo»; ninguno de los 10 secretos aparece en los 11 archivos JS de las páginas públicas. **Pendiente de 16.6:** el login real contra la nube (confirma que `NEXT_PUBLIC_*` quedó incrustado).
- [x] **16.6** Humo desplegado: `scripts/smoke-deployed.mjs` (login ES256, catálogo, pedido, tasa, `notifications/status`, anon sin sesión recibe 401) contra la URL pública; el agente real apunta a la API pública (`api.url`).
  - **Hecho así (2026-11-30):** `scripts/smoke-deployed.mjs` (16 pasos, todo ✔ contra https://erp-web-bridge-web.vercel.app y https://erp-web-bridge-api.vercel.app: salud y cabeceras, 401/404 sin sesión, anónimo sin lectura en Supabase, login ES256 de administrador y comprador, el agente empuja un producto y el comprador lo ve por RLS, tasa vigente, `notifications/status`, pedido del comprador → el agente lo recoge y lo confirma → el administrador lo ve sincronizado; falla con código 1 si algo no cumple, comprobado apuntándolo a una web inexistente). Además, una pasada con navegador en un teléfono emulado (Pixel 7): `apps/web/playwright.deployed.config.ts` + `apps/web/e2e-deployed/mobile.spec.ts` (3 pruebas: el comprador entra, busca, agrega y envía un pedido; el administrador entra al panel; el anónimo es enviado a /login; sin desbordamiento horizontal ni errores de JavaScript) con capturas. El **agente Go real** (mock, 20 productos y 5 clientes) corrió contra la API pública: entregó 2 lotes por HTTPS, el ciclo siguiente no envió nada (delta) y el latido y las bitácoras quedaron en la nube.
  - **Hallazgos para la Fase 17:** en pantallas estrechas el menú del panel de administración recorta «Salir» (se desborda a la derecha); el indicador del panel mostraba «Conectando…» en la captura (Realtime tarda unos segundos).
- [x] **16.7** `docs/deploy-vercel.md` (pasos, variables, límites del plan gratis, cómo volver a Docker) y actualizar `docs/deploy.md`.
  - **Hecho así (2026-11-30):** `docs/deploy-vercel.md` (por qué la API cabe y qué se resolvió, paso a paso con los comandos, variables de cada proyecto, operación, límites del plan gratis —Hobby es solo no comercial— y cómo volver a Docker) y aviso cruzado al inicio de `docs/deploy.md`.

### Gate 16
- [x] Desde un teléfono en otra red: login, catálogo y un pedido contra la web de Vercel y Supabase en la nube.
- [x] Los avisos de agente sin conexión y la tasa automática funcionan sin proceso permanente (solo `pg_cron`); no hay doble envío aunque el cron se solape.
- [x] Rate limiting compartido comprobado con dos instancias; sin secretos en el repositorio (gitleaks) ni en el bundle de la web.

## Fase 17: Pulido de la web y prueba de usuario
Rama: `phase-17/web-polish`

Contexto (ampliado el 2026-11-30 a petición del usuario): además del pulido ya previsto, la web gana **precio en vivo al cambiar la cantidad**, una **biblioteca de componentes** (botones con iconos), **alertas con estilo propio** (nada de `alert()` ni de mensajes rojos sueltos), mensajes claros ante **credenciales incorrectas** y **cierre de sesión por inactividad (5 min)**. Decisiones (autorización de usar siempre lo recomendado): iconos con `lucide-react` (ISC), botones propios con variantes (`class-variance-authority` + `clsx`, patrón de shadcn/ui), alertas emergentes con `sonner` (MIT) y diálogos bloqueantes con un componente propio sobre `<dialog>`; todas compatibles con React 19. Antes de instalar cada una: `pnpm view <paquete> peerDependencies` y `pnpm install` con la política de edad de pnpm 12.

- [x] **17.1** El formulario de `/acceso` conserva lo escrito tras un error del servidor (hoy React lo vacía).
- [x] **17.2** **Precio en vivo por cantidad.** En la tarjeta del catálogo, al escribir o cambiar la cantidad se actualizan ahí mismo el precio unitario aplicable (tramo por volumen y lista del comprador, con `resolveUnitPrice` de `shared-types`, la misma regla de la API), el total de la línea en USD y Bs y, si cambia de tramo, una nota («Con 10 unidades pagas $ 4,02 c/u: ahorras $ X»). Cantidad inválida o vacía: sin total y botón deshabilitado, sin errores. Pruebas de componente (límites de cada tramo, decimales, lista del comprador) y E2E. La API sigue siendo la autoridad del precio.
- [x] **17.3** **Biblioteca de UI.** `apps/web/components/ui/`: `Button` (variantes primario, secundario, peligro, fantasma y «comprar»; tamaños; estado de carga con indicador; solo icono con `aria-label`), iconos de `lucide-react` (carrito, salir, buscar, dólar, comprar, agregar, quitar, usuario, alerta) y tokens de color/espaciado en un solo lugar. Reemplazar los botones y enlaces-botón sueltos de login, registro, catálogo, carrito, «Salir» y la cabecera del panel; sin cambiar su texto accesible (los E2E existentes siguen valiendo). Documentar el uso en `docs/ui.md`.
- [x] **17.4** **Alertas con estilo.** Un `ToastProvider` (`sonner`) y un `ConfirmDialog`/`AlertDialog` propio (`<dialog>`: foco atrapado, Esc, `aria-live`, tema de la app, español) con tonos éxito, error, aviso e información. Sustituir los `<p role="alert">` rojos y los avisos del carrito: «Agregado al carrito», «Pedido recibido», crédito excedido, error del servidor, tasa fijada, acceso aprobado, etc. Los errores de formulario siguen enlazados al campo (`aria-describedby`) además de la alerta. Cero `alert()`/`confirm()` del navegador (prueba que lo comprueba).
- [x] **17.5** **Login con alertas claras.** Correo o contraseña incorrectos: alerta con estilo («Correo o contraseña incorrectos»), campos resaltados, el correo se conserva y el foco vuelve a la contraseña. Un **mismo mensaje** para usuario inexistente y clave mala (no revelar qué cuentas existen). Mensajes propios para cuenta sin acceso aprobado, demasiados intentos (429) y fallo de red. Pruebas unitarias del mapeo de errores y E2E.
- [x] **17.6** **Cierre de sesión por inactividad (5 min).** Sin actividad (ratón, teclado, toque, scroll) durante 5 minutos, se cierra la sesión, se limpia la caché privada de la PWA y se va a `/login?motivo=inactividad`, donde sale una alerta con estilo («Tu sesión se cerró por inactividad»). Aviso previo a los 4:30 con cuenta regresiva y «Seguir conectado». La actividad de **cualquier pestaña** cuenta (`localStorage`/`BroadcastChannel`), el temporizador sobrevive a que la pestaña esté en segundo plano (se compara contra la hora de la última actividad, no solo con un `setTimeout`) y se aplica a compradores y personal. Del lado del servidor, el `proxy.ts` rechaza una sesión cuya última actividad registrada tenga más de 5 minutos (cookie de actividad que renueva el cliente con un latido limitado a 1 por minuto). Tiempo configurable (`NEXT_PUBLIC_IDLE_TIMEOUT_MINUTES`, por defecto 5). Pruebas con reloj simulado y E2E.
- [x] **17.7** `/pedidos` del comprador (historial y estado de sus pedidos) y selector de organización para quien pertenece a varias.
- [x] **17.8** Accesibilidad y móvil: revisión con Lighthouse (rendimiento, accesibilidad, PWA 100 %) y teclado. Incluye el menú del panel, que recorta «Salir» en pantallas estrechas (hallazgo de la Fase 16).
- [x] **17.9** Recorrido manual de un comprador y de un administrador contra la nube (móvil y escritorio), ya con todo lo anterior desplegado: lista de hallazgos en `docs/evidence/phase-17.md` y arreglo de los que no sean cosméticos.
  _Hecho (2026-11-30): parte automática en la nube y recorrido en un teléfono Android real por el usuario, todo bien; un hallazgo cosmético (espacio de la fila de cantidad) corregido y redesplegado. Ver `docs/evidence/phase-17.md`._

### Gate 17
- [x] Un comprador nuevo completa solicitud de acceso, aprobación, pedido y consulta de su historial sin ayuda, en un teléfono.
- [x] Al subir la cantidad de un producto el precio y el total cambian en la misma tarjeta, con el tramo correcto, y coinciden con lo que cobra la API al confirmar el pedido.
- [x] Clave o usuario incorrectos muestran la alerta con estilo (sin revelar qué cuentas existen); tras 5 minutos sin actividad la sesión se cierra sola y la alerta de inactividad aparece (comprobado con un navegador real contra la web desplegada).
- [x] No queda ningún `alert()`/`confirm()` del navegador ni mensaje de error sin estilo en las pantallas principales.
- [x] Lighthouse: accesibilidad ≥ 90 y PWA 100 % en las pantallas principales.

## Fase 18: Pedir por WhatsApp (bot)
Rama: `phase-18/whatsapp-bot`

Producto aparte del de avisos. **Decisiones al inicio de la fase** (una sola tanda de preguntas): guion y tono de la conversación, qué puede hacer el bot (ver catálogo, pedir, consultar un pedido), cuándo pasa a una persona, y si el cliente se identifica por su teléfono registrado.

- [x] **18.1** Webhook entrante de WhatsApp Cloud API: verificación `hub.challenge`, firma `X-Hub-Signature-256` con el secreto de la app, idempotencia por id de mensaje, respuesta 200 inmediata y proceso asíncrono. Requiere URL pública con HTTPS (Fase 16).
- [x] **18.2** Vínculo teléfono → cliente. (a) Un número registrado con consentimiento se vincula a su comprador y cliente B2B (con crédito). (b) **Consumidor final** (decisión del usuario, 2026-12-01): si la tienda lo permite (`allow_consumers`), un número desconocido se registra por el propio chat con solo su nombre; sus pedidos van al cliente genérico «consumidor final» del ERP, **sin crédito** y a **pagar en la tienda**, con nombre y teléfono en el pedido. Si la tienda no lo permite, el desconocido recibe una respuesta fija con el enlace a `/registro` y no se crea nada.
- [x] **18.3** Motor de conversación **guiado, de preguntas cerradas** (botones y listas; poco o nada que escribir), con estado en base de datos: categorías → productos → cantidad por botones → resumen → confirmar; también buscar escribiendo un nombre. **El precio, el total y el crédito los decide siempre la API** (el bot no manda precios).
- [x] **18.4** Respuestas con texto libre dentro de la ventana de 24 h y con plantilla fuera de ella; límites por teléfono (anti-abuso) y pasar a una persona.
- [x] **18.5** Panel: conversaciones y botón «tomar el control»; el simulador (`scripts/whatsapp-sim.mjs`) recibe y envía mensajes entrantes para las pruebas.
- [x] **18.6** E2E con el simulador y documentación `docs/whatsapp-bot.md`.

### Gate 18
- [x] Una conversación completa en el simulador crea **un solo** pedido, con el precio y el crédito de la API; un mensaje duplicado o reintentado no lo duplica.
- [x] Firma inválida rechazada; un número desconocido solo recibe la respuesta fija (o el alta de consumidor final si la tienda lo permite) y **nunca un aviso proactivo** sin consentimiento; un consumidor final no tiene crédito; sin credenciales en el repositorio.

## Fase 19: Piloto real y producción
Rama: `phase-19/pilot-and-production`

Depende de terceros: no se puede cerrar sin un comercio piloto y sin la verificación de negocio en Meta. Las tareas se hacen cuando exista el insumo; la fase puede quedar abierta.

- [ ] **19.1** Piloto con un Saint real siguiendo `docs/saint-pilot.md`; guardar el informe de `erp-agent validate` como evidencia y añadir la variante de mapeo de esa versión.
- [ ] **19.2** Meta en producción: verificación del negocio, número propio, método de pago, plantillas aprobadas y token permanente de usuario del sistema; decidir un número de la plataforma o uno por comercio (si es por comercio, guardar un token por organización).
- [ ] **19.3** Validar el `ChrystalAdapter` contra un Chrystal real (pasos al final de `docs/chrystal.md`).
- [ ] **19.4** Supabase de producción: plan Pro (sin pausa), SMTP propio y confirmación de correo, copias de seguridad. (El rol dedicado para la ingesta pasó a la 20.6.)
- [ ] **19.5** Pendientes de seguridad: pasaron a la Fase 20 (20.3 a 20.5).
- [ ] **19.6** **Ensayo de instalación con un «comercio» simulado, sin cuenta de Saint** (se hace ANTES de la 19.1; no depende de terceros, solo de un segundo equipo Windows, físico o una máquina virtual). Idea: repetir el despliegue real, con red de verdad de por medio, usando el sandbox de Saint que ya existe (`saint-sql`, SQL Server 2022 en Docker con las tablas `SAPROD`, `SAEXIS`, `SACLIE`, `SAPEDIDO`… y el login restringido `erp_agent`) como si fuera el servidor del comercio.
  - **Servidor simulado:** el contenedor `saint-sql` en este equipo, con el puerto `14330` accesible por la red local (regla de firewall de Windows solo para la IP del segundo equipo) y el `erp_agent` como único login que se usa.
  - **Equipo «del comercio»:** el segundo equipo (o la VM) con el `erp-agent.exe` instalado como servicio (`erp-agent service install -encrypt-secrets`), con su DSN apuntando a la IP del servidor simulado, y con salida HTTPS a la API de pruebas de Vercel usando la clave de agente de una organización de pruebas propia. Sin abrir ningún puerto de entrada en el equipo del agente.
  - **Casos a comprobar con evidencia:** sincronización inicial (311 productos y 48 clientes); corte de internet y apagado brusco del equipo o del servicio y recuperación sin perder datos; reinicio del servidor de base de datos; actualización automática del agente (`docs/agent-update.md`); rotación de la clave del agente (`docs/secrets.md`); un pedido público de `/pedir/<tienda>` que baja como borrador al SQL simulado; y la huella de las tablas fiscales idéntica antes y después (como en la 22.5).
  - **Resultado:** un informe en `docs/evidence/` con lo que falló al instalar (permisos, firewall, DSN, certificados, rutas) y una guía de instalación corregida en `docs/saint-pilot.md`.
  - **Qué NO demuestra:** que el esquema real de Saint (nombres de columnas y variantes por versión) sea el que el mapeo supone ni cómo se comporta el Saint de verdad; eso solo lo dice una base real (19.1).
  - **Cómo cerrar esa brecha sin licencia:** si un comercio presta una copia de seguridad (`.bak`) de su base de Saint, se restaura en este mismo contenedor y se corre `erp-agent validate` contra ella; SQL Server solo necesita los datos, no hace falta tener instalado Saint. Con eso la 19.1 se adelanta casi entera.

### Gate 19
- [ ] (19.6, ensayo previo) Un agente instalado como servicio en un segundo equipo sincroniza contra el servidor simulado por la red, sobrevive a un corte, y un pedido público baja como borrador con las tablas fiscales intactas.
- [ ] Un pedido web real llega a un Saint real como borrador, con las tablas fiscales intactas (conteos antes y después).
- [ ] Un aviso de WhatsApp real llega a un cliente real con su consentimiento.

## Fase 20: Endurecimiento y robustez sin terceros
Rama: `phase-20/hardening`

Contexto (2026-12-01): la Fase 19 depende de Meta (el portfolio quedó **restringido** ese día por una detección de automatización; la revisión puede tardar unos 4 días) y de un comercio piloto. Esta fase junta lo que se puede hacer y verificar **sin terceros**: los pendientes de seguridad de `docs/security.md` (antes 19.4 parcial y 19.5) y dos mejoras del bot. Autorización del usuario: avanzar sin preguntar y usar lo recomendado.

- [x] **20.1** **Estados de entrega de WhatsApp.** El webhook ya registra los `failed` (código y motivo). Guardar el estado de cada mensaje del bot (`sent`, `delivered`, `read`, `failed` con código) en `whatsapp_outbound` por `wa_message_id`, tolerando que lleguen fuera de orden (nunca retroceder de `read` a `delivered`) y repetidos; verlo en el hilo del panel de conversaciones (✓, ✓✓, error). Pruebas del parser, de integración y E2E con el simulador (que emite estados).
- [x] **20.2** **Aviso a la tienda cuando el bot pasa una conversación a una persona** (asesor, 2 malentendidos o crédito excedido): evento y plantilla nuevos en `notifications.ts`, al personal con consentimiento, una sola vez por traspaso. La plantilla se crea en Meta cuando haya acceso.
- [x] **20.3** **CSP con nonces** en la web (scripts con nonce; estilos con `'unsafe-inline'` por sonner y los `style` de React: decisión anotada en `docs/security.md`) sin romper Next, la PWA ni Realtime; informe de infracciones. Comprobar con Playwright que no hay violaciones en las pantallas principales y que Lighthouse sigue en 100.
- [x] **20.4** **Cifrar `agent.yaml` con DPAPI** (alcance máquina) en el agente: comando para cifrar el archivo existente, lectura transparente, y el servicio de Windows sigue arrancando. Prueba real del servicio.
- [x] **20.5** **Rotación de claves:** clave del agente (la nueva convive con la anterior durante un plazo y la vieja se revoca) y del token de WhatsApp (guía y comprobación). Panel o script, con pruebas.
- [x] **20.6** **Rol de base de datos dedicado para la API/ingesta** (hoy `postgres`): privilegios mínimos por tabla, probado con la suite completa y con RLS.

### Gate 20
- [x] Un mensaje del bot muestra su estado de entrega en el panel (probado con el simulador).
- [x] Sin infracciones de CSP en las pantallas principales y Lighthouse sin bajar.
- [x] El servicio de Windows arranca con un `agent.yaml` cifrado y no se puede leer en texto plano.
- [x] Rotar la clave del agente no interrumpe la sincronización; la clave vieja deja de valer tras el plazo.
- [x] La API funciona con el rol dedicado y no puede tocar lo que no le corresponde.

## Fase 21: Limpieza y pequeñas mejoras
Rama: `phase-21/cleanup`

Contexto (2026-12-01): tareas chicas que quitan riesgo mientras la Fase 19 espera a terceros (Meta, comercio piloto). Se hacen sin esperar a nadie. Sin preguntas entre tareas (autorización vigente).

- [x] **21.1** **Arreglar la intermitencia de `apps/web/e2e/idle.spec.ts`** (cookie de actividad del servidor: «una cookie de hace más de 5 minutos termina la sesión» y «también protege /admin y /carrito»). Falla cerca de 1 de cada 12 corridas y ya fallaba antes de la Fase 20: llega a `/login` sin `?motivo=inactividad`, o sea que el servidor no ve al usuario con sesión. Encontrar la causa (carrera entre el inicio de sesión y el `goto`, cookie que aún no se fijó, o un fallo real del proxy) y corregirla de raíz, no con reintentos. Criterio: 40 corridas seguidas del archivo sin fallar.
- [x] **21.2** **El instalador del agente cifra `agent.yaml` solo.** `erp-agent service install` ofrece cifrar los secretos con DPAPI al instalar (`-encrypt-secrets`, y avisa si quedan en texto plano), para que no dependa de que alguien recuerde `config encrypt` en el comercio. Pruebas del comando y del script `test-windows-service.ps1` (instalar con cifrado y arrancar). Documentar en el README del agente y en `docs/saint-pilot.md`.
- [x] **21.3** *(diferida, decisión del 2026-12-01)* «Repetir último pedido» en el bot pasó al backlog posterior: conviene hacerla cuando el bot funcione con Meta real (la cuenta está restringida) para poder probarla de punta a punta.

### Gate 21
- [x] `idle.spec.ts` pasa 40 corridas seguidas (`--repeat-each=40`).
- [x] Un agente instalado con `-encrypt-secrets` arranca como servicio con `agent.yaml` cifrado (prueba real del servicio de Windows).
- [x] (21.3 diferida: no aplica a esta fase; ver el backlog posterior).

## Fase 22: Pedir sin cuenta, por cédula o RIF
Rama: `phase-22/pedir-sin-cuenta`

Contexto (2026-12-02): el comercio real (Puerto Ordaz, con Saint) hoy recibe los pedidos por WhatsApp; un **vendedor** los teclea en Saint y la **cajera** (módulo de facturación) los cobra y factura. Objetivo: que el cliente haga el pedido solo y llegue a facturación como **borrador**, sin que el vendedor lo teclee. Somos el **mediador**: no decidimos quién puede comprar ni cobramos; cada comercio restringe las ventas a su manera. Funciona sin Meta, así que se puede probar de punta a punta ya.

Decisiones del usuario (2026-12-02, ya resueltas, no volver a preguntar): (1) **Opción A:** el cliente arma y confirma el pedido y baja a Saint como borrador; **la tienda cobra** (no hay crédito ni verificación de pago). (2) **Opción C como respaldo:** una persona de la tienda puede hacer el pedido a nombre del cliente desde el panel, y la página tiene un enlace de ayuda a WhatsApp. (3) **Se identifica por cédula o RIF**, no por teléfono (varias personas comparten un número). Si el documento ya existe en Saint, el pedido va a ese cliente; si no, se piden nombre, apellido y teléfono. (4) **No importa que alguien pida a nombre de otro.** Decisiones de diseño tomadas aquí: el canal público usa la **lista de precios pública** de la tienda para todos (el precio de un cliente de Saint no se revela con solo saber su cédula; los clientes con cuenta usan su acceso B2B); **nunca se muestran datos del cliente que ya existe** (ni nombre ni precios ni crédito); los clientes nuevos van al cliente genérico «consumidor final» del ERP con nombre, cédula y teléfono en el pedido (no se escribe en tablas maestras de Saint); sin captcha de terceros: límites por IP, cédula y teléfono más un campo trampa.

- [x] **22.1** **API pública de catálogo y pedido (sin JWT).** `GET /v1/public/orgs/:slug/catalog` (productos activos con precio público en USD y Bs, existencias y categorías, paginado y con búsqueda) y `POST /v1/public/orgs/:slug/orders` con `{ document, firstName, lastName, phone, items[{sku, quantity}], note?, idempotencyKey }`. Normaliza la cédula o RIF (`V-12.345.678`, `v12345678`, `J-12345678-9`) y la busca entre los clientes activos de la tienda por `tax_id`; si existe, el pedido va a ese cliente; si no, al cliente genérico. Sin validar crédito (`skipCredit`), canal `web_public`, idempotente por `idempotencyKey`, y la API fija precios y totales. **Nunca devuelve datos del cliente encontrado.** Migración con la tienda que lo activa (`public_orders_enabled`, apagado por defecto). Pruebas de integración.
- [x] **22.2** **Antiabuso y privacidad.** Límites por IP, por cédula y por teléfono en la base (la tabla de límites ya existe), campo trampa, máximo de líneas y de cantidad por pedido, tamaño de cuerpo, validación estricta de documento y teléfono (Venezuela: `0412…`, `+58…`), mensajes de error sin revelar si un documento existe, y registros sin cédula completa ni teléfono. Pruebas de abuso (ráfagas, documentos inválidos, cuerpo gigante, enumeración de cédulas).
- [x] **22.3** **Página pública `/pedir/<slug>`** (sin inicio de sesión, pensada para el teléfono): buscar y filtrar el catálogo, carrito en el navegador, y al confirmar pedir primero cédula o RIF y luego, si hace falta, nombre, apellido y teléfono. Pantalla de «Pedido recibido» con el número y el aviso «paga y retira en la tienda». Botón «¿Necesitas ayuda?» que abre WhatsApp con la tienda (`wa.me`, sin Meta). Accesible, Lighthouse 90+ y PWA coherente con el resto.
- [x] **22.4** **Respaldo C y panel de la tienda.** Pantalla `/admin/pedir` para que el vendedor haga el pedido **a nombre de un cliente** buscando por cédula o RIF (reutiliza el catálogo y el motor de precios; sin crédito), la lista de pedidos muestra canal, nombre, cédula (parcial) y teléfono, ajuste «Pedidos públicos» (activar, enlace para copiar y código QR, cliente genérico) y el aviso de pedido nuevo a la cajera que ya existe.
- [x] **22.5** **Del navegador a Saint de punta a punta.** E2E: persona sin cuenta pide con una cédula nueva (queda en el cliente genérico con sus datos en el pedido) y con una cédula de un cliente de Saint (queda en ese cliente, sin revelar nada en la respuesta); el agente real escribe el borrador en el sandbox de Saint y las tablas fiscales quedan intactas; reintento con la misma clave no duplica; límites de abuso. Documento `docs/pedidos-publicos.md` para el comercio (qué es, cómo activarlo, qué ve la cajera) y mención en el README.
- [ ] **22.6** *(opcional, solo si el usuario lo confirma tras ver la demostración del bot)* **El bot de WhatsApp identifica por cédula o RIF** en vez de por teléfono, con la misma lógica de 22.1. Depende de Meta para probarse de verdad; con el simulador sí se prueba.

### Gate 22
- [x] Una persona sin cuenta pide por `/pedir/<slug>` con una cédula nueva y el borrador llega a Saint con su nombre, cédula y teléfono (agente real contra el sandbox).
- [x] Con la cédula de un cliente de Saint, el borrador queda a nombre de ese cliente y la respuesta pública no muestra nada de él.
- [x] El abuso se frena: ráfagas, documentos inválidos, enumeración de cédulas y cuerpos enormes, sin crear pedidos de más.
- [x] El vendedor hace un pedido a nombre de un cliente desde el panel.
- [x] Lighthouse en `/pedir/<slug>` en teléfono: rendimiento, accesibilidad y buenas prácticas de 90 o más.
- [x] Las tablas fiscales del sandbox de Saint no cambian.

## Fase 23: Instalador del agente para el primer despliegue
Rama: `phase-23/agent-installer`

Contexto (2026-12-03): hoy instalar el agente en un comercio exige copiar `agent.example.yaml`, editarlo a mano (URL de la API, clave, DSN con la contraseña codificada, ruta del mapeo), probar por separado el ERP y la API, y acordarse de cifrar los secretos. Es lo que más se notaría en el piloto. Esta fase deja **un solo comando guiado** que escribe la configuración, comprueba todo ANTES de instalar, instala el servicio cifrado y confirma que el agente quedó conectado. También es la base de la tarea 19.6 (ensayo con un segundo equipo) y de la 19.1 (piloto).

Decisiones (autorización total del 2026-12-03, ya resueltas, no volver a preguntar): (1) el asistente vive en el propio `erp-agent` (Go): `erp-agent setup`, con preguntas sencillas y también sin preguntas (flags y variables de entorno) para instalar desde un script; (2) el envoltorio de Windows es un `install.ps1` dentro de un **paquete zip** con suma SHA-256, no un MSI; (3) el asistente **no crea el login SQL** ni toca el ERP: eso lo hace el administrador de SQL Server del comercio con el script de `docs/saint-pilot.md` (paso 1); el asistente solo comprueba que el login sea el restringido; (4) los secretos nunca se imprimen ni se pasan por la línea de comandos del servicio; la clave y la contraseña se piden sin eco o llegan por entorno; (5) si algo falla a mitad, se deshace lo que el asistente creó (servicio y archivos nuevos) y se dice por qué.

- [x] **23.1** **`erp-agent setup`: configuración y comprobaciones.** Pregunta (o toma de flags y entorno `ERP_AGENT_*`) la URL de la API, la clave del agente, el tipo de ERP y los datos de conexión (servidor, puerto, base, usuario y contraseña; el asistente arma la DSN y **codifica** los caracteres especiales), y la carpeta de instalación (`C:\ProgramData\ErpAgent` por defecto). Copia el mapeo del ERP a esa carpeta, escribe `agent.yaml` con permisos restringidos y **comprueba antes de instalar**: la API responde por HTTPS y acepta la clave; el ERP responde y el login es el restringido (se niega con `sa` o con permisos de más); el mapeo carga y hay productos y clientes que leer. Cada fallo dice qué pasó y qué hacer, sin mostrar secretos. Pruebas unitarias (armado de la DSN, mensajes, no filtra secretos) y contra el sandbox de Saint.
- [x] **23.2** **Instalar el servicio y confirmar.** Tras las comprobaciones, el asistente instala el servicio con `-encrypt-secrets` (reutiliza `service install`), lo arranca, espera el **primer latido** en la API y dice «conectado, versión X». Si algo falla, deshace lo creado (servicio y archivos nuevos) y conserva un registro de lo ocurrido; con `-keep` no deshace. Es idempotente: volver a correrlo sobre una instalación existente no la rompe (pide confirmación o usa `-yes`).
- [x] **23.3** **Paquete de instalación y `install.ps1`.** `scripts/build-agent-package.mjs` arma un zip con `erp-agent.exe`, los mapeos, `install.ps1`, un `LEEME` corto y un `SHA256SUMS`, e imprime la suma del zip para mandarla aparte. `install.ps1` pide elevación (UAC), verifica el SHA-256 del ejecutable contra `SHA256SUMS`, lanza `erp-agent setup` y, si el usuario lo pide, desinstala (`-Uninstall`). Probado con PowerShell 5.1.
- [x] **23.4** **Prueba de punta a punta y documentación.** `scripts/test-agent-installer.ps1` (elevado, como `test-windows-service.ps1`): desde el zip, instala contra la API local y el sandbox de Saint, comprueba servicio, `agent.yaml` cifrado, latido en la API, catálogo sincronizado, un pedido que baja como borrador con las tablas fiscales intactas, y desinstala dejando todo limpio; incluye los casos de fallo (clave mala, ERP caído, login con permisos de más) y que no se queda nada instalado. Documento `docs/agent-install.md` para quien instala (qué necesita, el comando, qué ve, qué hacer si falla, cómo desinstalar), el paso de instalación de `docs/saint-pilot.md` y el README del agente actualizados.

### Gate 23
- [x] Desde el zip y con un solo comando, un equipo limpio queda con el agente como servicio, configuración cifrada, conectado a la API y con el catálogo sincronizado.
- [x] Un pedido web baja como borrador al sandbox de Saint con las tablas fiscales intactas (huella antes y después).
- [x] Con una clave mala, un ERP caído o un login con permisos de más, el asistente se detiene antes de instalar, explica el motivo y no deja nada instalado.
- [x] Ningún secreto aparece en la salida del asistente, en el registro ni en la línea de comandos del servicio.
- [x] Desinstalar deja el equipo sin servicio y sin los archivos que creó el asistente (los datos y la configuración solo con la opción explícita).

## Fase 24: Rediseño visual de la tienda
Rama: `phase-24/storefront-redesign`

Contexto (2026-12-04): el front funciona pero se ve muy simple (cabecera con muchos botones sueltos, categorías como una fila de píldoras, búsqueda con botón, carrito como botón con texto). Esta fase rediseña la parte que ve el cliente: el catálogo del comprador (`/catalogo`), la tienda pública (`/pedir/<tienda>`) y sus pantallas vecinas (carrito, pedido, mis pedidos, entrar, registro). No cambia ninguna regla de negocio, API ni base de datos.

Decisiones (autorización total del 2026-12-04, ya resueltas, no volver a preguntar): (1) patrón de tienda moderna: cabecera fija con **hamburguesa a la izquierda** (abre un panel lateral con las **categorías**), buscador ancho al centro y, a la derecha, el **carrito** y el menú de cuenta; (2) el buscador **busca mientras se escribe** (espera ~350 ms tras la última tecla, sin Enter ni botón obligatorio; la lupa y Enter siguen funcionando, también sin JavaScript); (3) el carrito es **solo un icono de color con el número de productos** (la palabra va en el `aria-label` para lectores de pantalla); (4) el menú de cuenta (Mis pedidos, Avisos, Panel, Solicitudes, empresa, Salir) pasa a un menú desplegable de la cabecera; (5) se mantienen el color de marca esmeralda y el contraste (accesibilidad ≥ 90, PWA 100); (6) sin fuentes externas (pila del sistema) para no depender de internet ni de la CSP; (7) el panel de administración queda fuera de esta fase.

- [x] **24.1** **Fundamentos visuales.** Tokens nuevos en `globals.css` (fondo suave, sombras, radios, color de acento para el contador del carrito, pila tipográfica del sistema), componentes base (`Badge`, `Chip`, `Card`) en `components/ui` y `docs/ui.md` actualizado. Pruebas de los componentes.
- [x] **24.2** **Cabecera de tienda compartida.** `components/store/`: `StoreHeader` fija, `CategoryDrawer` (hamburguesa + panel lateral con `<dialog>` modal: foco atrapado, Esc, cierra al elegir), `LiveSearch` (búsqueda mientras se escribe con espera, conserva categoría y filtros, vuelve a la página 1, botón de lupa y de limpiar, enfoque estable), `CartButton` (icono de color, contador, sin la palabra) y `AccountMenu`. Pruebas unitarias de cada uno.
- [x] **24.3** **Catálogo del comprador y tienda pública.** Las dos usan la cabecera nueva; tarjetas de producto rediseñadas (imagen o marcador, categoría, nombre, precio en USD y Bs con jerarquía, existencias, agregar); chip del filtro activo con «quitar», contador de resultados, estado vacío con salida, paginación clara y esqueleto de carga. Responsive de 360 px a escritorio.
- [x] **24.4** **Pantallas vecinas.** Carrito, pedido (tienda pública), mis pedidos, entrar, registro, acceso y avisos con el mismo encabezado y estilo; el carrito de la cabecera sin texto en todas.
- [x] **24.5** **Pruebas y evidencia.** E2E actualizados a los nuevos controles y nuevos (buscar sin Enter, hamburguesa con categorías, carrito sin texto con contador, teclado y móvil), Lighthouse (accesibilidad ≥ 90, PWA 100) y capturas de antes/después en `docs/evidence/phase-24/`. Web desplegada en la nube de pruebas.

### Gate 24
- [x] En `/catalogo` y `/pedir/<tienda>` las categorías solo aparecen dentro de la hamburguesa (esquina superior izquierda) y el panel se opera con teclado (abrir, Tab atrapado, Esc cierra, el foco vuelve a la hamburguesa).
- [x] Escribir en el buscador filtra los productos sin pulsar Enter ni un botón; borrar el texto devuelve el catálogo completo; la categoría elegida se conserva.
- [x] El carrito es un icono de color con el número de productos y sin la palabra «Carrito» a la vista; su nombre accesible sigue diciendo «Carrito».
- [x] Sin desbordes horizontales a 360 px y cabecera usable en teléfono, tableta y escritorio.
- [x] Lighthouse: accesibilidad ≥ 90 y PWA 100 en las pantallas rediseñadas; sin errores de consola ni de CSP.
- [x] Suites completas en verde (web unitarias y E2E, API, scripts, RLS) y el CI del PR.

## Fase 25: Portada con las tiendas
Rama: `phase-25/stores-landing`

Contexto (2026-12-04): hoy `/` es una página de relleno y el cliente natural no tiene por dónde empezar: o conoce el enlace `/pedir/<tienda>` o cae en el login. Esta fase convierte `/` en la **portada de la plataforma**: la lista de tiendas que aceptan pedidos sin cuenta, para que el cliente natural elija una y compre sin ver nunca el login, y el mayorista tenga su «Iniciar sesión» arriba a la derecha.

Decisiones (autorización total del 2026-12-04, ya resueltas, no volver a preguntar): (1) la portada lista **solo las tiendas con pedidos públicos activos** (las mismas que ya responden en `/pedir/<slug>`); cada tarjeta muestra el nombre, la cantidad de productos y lleva a `/pedir/<slug>`; (2) endpoint público nuevo `GET /v1/public/stores` (sin JWT, con límite por IP, solo `slug`, `name` y `product_count`, nada más); (3) mismo estilo verde de la tienda, con movimiento al pasar el ratón (la tarjeta se eleva, el icono crece, la flecha se desplaza; todo se apaga con «reducir movimiento»); (4) **«Iniciar sesión» arriba a la derecha** en la portada y en la tienda pública (`/pedir/<slug>`), que lleva al login que ya existe; con sesión iniciada el botón de la portada pasa a ser «Mi catálogo» (desde ahí, el menú de cuenta ya trae el Panel y el cambio de empresa, como hoy); (5) buscador de tiendas en vivo (sin Enter) cuando hay más de 6; (6) sin logos ni datos nuevos en la base: el icono de cada tienda es su inicial sobre un degradado verde que sale de su `slug` (siempre el mismo); (7) sin fuentes externas; accesibilidad ≥ 90 y PWA 100; (8) el login y el flujo del mayorista no cambian.

- [x] **25.1** **API.** `GET /v1/public/stores`: tiendas activas con pedidos públicos habilitados y cliente genérico activo, con `product_count` (productos activos), orden por nombre, tope razonable (100). Esquema en `shared-types`, límite por IP, documentado en OpenAPI. Pruebas de integración (solo salen las habilitadas, no sale nada sensible, orden, tienda apagada o inactiva no aparece).
- [x] **25.2** **Portada.** `/` con cabecera (marca y «Iniciar sesión»), banner verde, tarjetas de tienda con movimiento, buscador en vivo, estado vacío y pie. Pruebas unitarias.
- [x] **25.3** **«Iniciar sesión» en la tienda pública** y el estado con sesión (Mi catálogo / Panel) en la portada. Pruebas.
- [x] **25.4** **Pruebas y evidencia.** E2E (portada lista las tiendas, clic lleva a la tienda, sin login para el cliente natural, «Iniciar sesión» lleva al login, tienda apagada no aparece, teclado, 360 px), Lighthouse y capturas en `docs/evidence/phase-25/`. API y web desplegadas en la nube de pruebas.

- [x] **25.5** **Ajustes tras la revisión** (2026-12-04): trazos de las tarjetas visibles sin el ratón; se quita el bloque «¿Eres cliente mayorista?» de la portada (queda «Iniciar sesión» arriba y «Crear cuenta» dentro del login); fondo con puntos, manchas y pelotitas suaves y baratas de pintar.

### Gate 25
- [x] `/` muestra las tiendas con pedidos públicos activos y solo esas; un clic lleva a `/pedir/<slug>` sin pedir cuenta.
- [x] «Iniciar sesión» está arriba a la derecha en la portada y en `/pedir/<slug>` y lleva al login; con sesión muestra «Mi catálogo».
- [x] Las tarjetas se mueven al pasar el ratón y respetan «reducir movimiento».
- [x] `GET /v1/public/stores` no filtra nada fuera de `slug`, `name` y `product_count`, y está limitado por IP.
- [x] Sin desbordes a 360 px; Lighthouse accesibilidad ≥ 90 y PWA 100 en `/`; sin errores de consola ni CSP.
- [x] Suites completas en verde y el CI del PR.

## Backlog posterior
- **Rendimiento de `/pedir/<tienda>` tras el rediseño** (hallazgo de la Fase 24, ver `docs/evidence/phase-24.md`): bajó de 90–95 a ~66–80 en Lighthouse por la hidratación de más componentes de cliente (cabecera y selector de cantidad de cada tarjeta). Hidratar bajo demanda o aligerar; recuperar ≥ 90.
- **«Repetir último pedido» en el bot de WhatsApp** (antes 21.3): botón en el menú que arma el carrito con las líneas del último pedido del cliente (solo SKU y cantidades; precio y crédito los decide la API) y lo lleva al resumen para confirmar. Pruebas del motor, E2E con el simulador y mención en `docs/whatsapp-bot.md`. Hacerla cuando Meta libere la cuenta.
- Varias claves públicas del agente a la vez; instalador del agente para el primer despliegue; confirmar la actualización del agente por sincronización completada.
- Sincronizar precios por lista desde el agente; multicompañía en Odoo.
