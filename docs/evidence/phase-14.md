# Evidencia: Fase 14 (Notificaciones por WhatsApp)

Rama `phase-14/whatsapp`. Verificado el 2026-11-29 desde un estado limpio: `pnpm db:reset` (base recreada con todas las migraciones, incluida `20261129000200_notifications.sql`, y el seed), `pnpm build`, la pila local completa de Supabase y el simulador de la Cloud API levantado por Playwright. **No se envió ningún mensaje real**: el proveedor es el simulador local y no hay credenciales de Meta en el repositorio.

## Criterios del Gate 14

| Criterio | Comando | Resultado esperado | Resultado real | Veredicto |
|---|---|---|---|---|
| E2E con el simulador: cada evento genera su mensaje una sola vez, sin consentimiento no se envía | `pnpm exec playwright test e2e/whatsapp.spec.ts` en `apps/web` (parte de `pnpm e2e`); API real con `WHATSAPP_API_BASE` hacia `scripts/whatsapp-sim.mjs`, revisión cada 2 s, panel y base reales | Un mensaje por evento y destinatario con consentimiento; ninguno sin consentimiento; nada se repite | Pasa (10 pruebas, 2 min). **Pedido recibido** sin consentimiento del comprador: solo el personal recibe «Nuevo pedido … por $ 20,00», 1 mensaje, y tras 7 s de revisiones (3 pasadas) sigue siendo 1; con consentimiento dado en la web: comprador 1 + personal 1 = 2, estables. **Enviado al ERP**: solo el comprador, con la referencia `PW0000042`. **Rechazado**: el personal recibe el motivo (saneado: `SKU "X" inexistente en el ERP`), el comprador un aviso sin «SKU» ni detalles. **Consentimiento retirado**: el comprador no recibe nada y el personal sí; queda constancia (`revoked_at`). **Agente sin conexión**: 1 mensaje por caída, estable; vuelve, se cae otra vez: 2.º aviso. **Acceso aprobado**: con teléfono y consentimiento dados al pedir acceso llega 1 mensaje al solicitante y su teléfono queda registrado como `access_request`; pedir acceso no avisa; un teléfono sin consentimiento se rechaza y no se guarda; el nuevo comprador recibe luego los avisos de los pedidos de su cliente. **Fallos**: un 503 se reintenta (1 → 2 intentos, sale); una plantilla inexistente en Meta (132001) queda `failed` con el motivo en el registro y se reencola con «Reintentar» desde el panel, saliendo una sola vez. **Plantilla apagada**: no envía. **Privacidad**: los teléfonos de compradores y del registro salen enmascarados (`+58414***4567`); los eventos no se leen por la API REST ni siquiera con un administrador | ✅ |
| No hay credenciales en el repositorio | `gitleaks detect --config .gitleaks.toml` (la misma configuración del CI) y búsqueda de tokens (`git grep`) | 0 hallazgos | Pasa: **108 commits escaneados, 0 hallazgos**; ningún `WHATSAPP_ACCESS_TOKEN` con valor ni token de Meta (`EAA…`) en el árbol. El token solo se lee del entorno de la API (`WHATSAPP_ACCESS_TOKEN`), `.env.example` lo trae comentado y vacío, y el simulador usa `sim-token`, que no es un secreto. Una prueba de la API confirma que la respuesta del estado del proveedor no incluye ningún token | ✅ |

## Verificación completa

| Comprobación | Resultado |
|---|---|
| `bash scripts/validate-workflow.sh` | RESULTADO: OK |
| `pnpm build` | código 0 |
| `pnpm lint` / `pnpm format:check` | código 0 / código 0 |
| `pnpm test` | shared-types **162** (6 suites), web **129** (11 suites), API **343** (20 suites), todo en verde |
| `pnpm test:db` (RLS) | **88** pasaron, 0 fallos (20 nuevas de notificaciones: ajustes, plantillas, destinatarios y consentimiento, cola, `retry_notification`, triggers) |
| `pnpm test:scripts` | **20** pasaron (4 nuevas del simulador de WhatsApp) |
| `go build`, `go vet`, `gofmt -l` en `packages/erp-agent` | código 0 / código 0 / vacío (el agente no cambió) |
| `go test -race -count=1 ./...` con los DSN de Odoo, Saint y Chrystal | 19 paquetes `ok` |
| `pnpm e2e` (`apps/web`) | **86 pasaron**, 6 saltadas (las de siempre), 7,5 min; incluye `whatsapp.spec.ts` (10), `orders-to-chrystal`, `orders-to-odoo` y `orders-to-erp` contra sus sandboxes reales |

### Fallos encontrados y corregidos durante el Gate

- **Expresión regular de PostgreSQL:** `^[a-z0-9_]{1,512}$` en el `CHECK` del nombre de plantilla falla con «regular expression is too complex» (`2201B`): PostgreSQL limita las repeticiones a 255. Se bajó a 255 en la migración y en `shared-types` (Meta admite 512; no hay plantillas con nombres tan largos). Lo detectó la primera corrida de RLS.
- **Desde el estado limpio (`pnpm lint`, `pnpm test`):** una expectativa de texto de `shared-types` seguía con «USD 12,30» (el formato real es «$ 12,30») y una prueba de la API usaba `any`. Corregido y repetido.
- **E2E:** (1) navegar justo después del clic de «Entrar» perdía la petición (se espera a salir de `/login`); (2) Next añade su propio `role="alert"`; (3) tras un error del servidor React vacía el formulario de pedir acceso (comportamiento previo de la pantalla) y la prueba debe volver a llenarlo; (4) con `-g` una prueba de una serie `describe.serial` no puede correr sola: depende de las anteriores.

## Qué se entregó

- **Puerto y proveedor (14.1):** `Notifier` (`apps/api/src/notifications/notifier.ts`) con el proveedor WhatsApp Cloud API (`whatsapp-cloud.notifier.ts`: POST a `{base}/{phone_number_id}/messages` con una plantilla; clasifica los errores en transitorios, de límite de envíos con `Retry-After` y permanentes; nunca devuelve el token en un error); catálogo de plantillas, eventos, teléfonos E.164 y saneo de parámetros en `shared-types/src/notifications.ts`; configuración solo por entorno (`WHATSAPP_*`); **simulador local** `scripts/whatsapp-sim.mjs` que valida el cuerpo como Meta y permite programar fallas.
- **Eventos, consentimiento y cola (14.2, 14.3):** migración `20261129000200_notifications.sql`: ajustes y plantillas por organización, destinatarios con `consent_at`/`revoked_at`/origen del consentimiento, eventos anotados por triggers (`web_orders`, `customer_access_requests`) e idempotentes, cola con «una sola vez», `retry_notification`, y teléfono y consentimiento opcionales al pedir acceso. `NotificationsService`: detecta agentes sin conexión (una vez por caída), convierte eventos en mensajes solo para destinatarios con consentimiento vigente, envía con reintentos (30 s, 1, 2, 4 min… hasta 5) y caducidad (24 h), re-comprueba el consentimiento al enviar y recupera envíos que quedaron a medias. RLS: el comprador gestiona solo su fila; el personal raso no ve destinatarios; la cola solo la lee un administrador.
- **Panel (14.4):** `/admin/notificaciones` (estado del proveedor, activar, plantillas con su texto para Meta, destinatarios del personal, compradores con consentimiento, registro de envíos con reintento y actualización automática), `/cuenta/notificaciones` (el comprador da y retira su consentimiento), campos opcionales en `/acceso`, enlaces en el panel y el catálogo; `docs/whatsapp.md`.
- **Decisiones (aplicadas sin preguntar por la autorización del usuario del 2026-11-29):** credenciales globales de la plataforma por entorno (no por organización); avisos apagados por defecto; consentimiento registrado por fila (no un simple campo); eventos por triggers de base de datos para cubrir también lo que cambia fuera de la API (la aprobación de accesos va por PostgREST); solo plantillas (sin texto libre); avisos al comprador sin detalles internos.
