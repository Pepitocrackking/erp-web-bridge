# Evidencia de la Fase 18: pedir por WhatsApp (bot)

Verificado el 2026-12-01 en la rama `phase-18/whatsapp-bot`, partiendo de `pnpm db:reset` (las 25 migraciones aplicadas desde los archivos sobre una base nueva).

## Criterios del Gate

| Criterio | Comando | Resultado esperado | Resultado real | Veredicto |
|---|---|---|---|---|
| Una conversación completa en el simulador crea **un solo** pedido con el precio y el crédito de la API | `pnpm exec playwright test` (en `apps/web`), `e2e/whatsapp-bot.spec.ts` › «una conversación completa…» | 1 pedido, 3 × $ 5,00 = $ 15,00, `status=pending_sync`, `channel=whatsapp`, `source_ref=wa:<wamid>` | Pasa (18,9 s). El cliente solo tocó opciones: sus mensajes guardados no contienen `price`, `precio`, `usd` ni `total` | OK |
| Un mensaje duplicado o reintentado no lo duplica | mismo spec | Meta reenvía el mismo `wamid`: `{received:0, duplicates:1}`, sin respuesta nueva; el mensaje reprocesado (`status='pending'`) no crea otro pedido | Pasa: sigue habiendo 1 pedido | OK |
| El crédito lo decide la API | spec «sin crédito suficiente…» | Comprador con $ 5 de crédito pidiendo $ 15: no hay pedido y la conversación queda `human/credit` | Pasa (11,7 s) | OK |
| Firma inválida rechazada | spec «una firma inválida se rechaza…» y `whatsapp-panel.spec.ts` | Webhook responde 401 y `whatsapp_inbound` no cambia | Pasa; además `signature.spec.ts` (unitaria) y `whatsapp-webhook.int.spec.ts` | OK |
| Un número desconocido solo recibe la respuesta fija y **nunca un aviso proactivo** | spec «un número desconocido…» | 1 sola respuesta con el enlace `/registro`; 0 filas en `whatsapp_consumers`, `notification_recipients`, `notification_outbox` ni pedidos; tras 6 s sigue habiendo 1 mensaje | Pasa (8,5 s) | OK |
| El alta de consumidor final (si la tienda lo permite) y que **no tenga crédito** | spec «un consumidor final se registra por el chat…» | Alta por el chat, pedido con `pay_at_store=true`, cliente genérico (crédito 0) y total $ 15 sin validar crédito; no entra en `notification_recipients` | Pasa (13,5 s) | OK |
| Sin credenciales en el repositorio | revisión del diff `main...HEAD` (patrones de secreto y cadenas largas); el CI corre gitleaks sobre todo el historial | Ninguna credencial | Solo dos constantes de prueba evidentes (`app-secret-de-prueba`, `secreto-de-prueba-del-simulador`); Playwright genera al azar el secreto de la app en cada corrida | OK (gitleaks lo confirma el CI del PR) |

## Verificación completa

| Comando | Resultado |
|---|---|
| `bash scripts/validate-workflow.sh` | `RESULTADO: OK` |
| `pnpm build` / `pnpm lint` / `pnpm format:check` | 3 de 3, 4 de 4 y «All matched files use Prettier code style» |
| `pnpm test` | shared-types 162, API **628** (39 suites), web **284** (21 suites) |
| `pnpm test:db` | RLS 111 de 111 |
| `pnpm test:scripts` | 42 de 42 (incluye 9 del simulador de conversación) |
| `go build/vet`, `gofmt -l`, `go test -race ./...` (en `packages/erp-agent`) | 19 paquetes `ok`, sin cambios de formato |
| `pnpm exec playwright test` (en `apps/web`) | **130 pasan, 6 saltadas**, 0 fallan (10,4 min) |

## Qué entregó la fase

- **18.1** Webhook entrante firmado (`X-Hub-Signature-256` sobre el cuerpo crudo), verificación `hub.challenge` e idempotencia por `wamid`.
- **18.2** Vínculo teléfono → cliente: comprador B2B, consumidor final (opcional por tienda) y desconocido.
- **18.3** Motor de conversación guiado de preguntas cerradas con el estado en la base; el precio, el total y el crédito los decide la API.
- **18.4** Envío por la Cloud API: ventana de 24 h, plantilla de reapertura para el personal, orden y exactitud por teléfono, reintentos y límites anti-abuso por teléfono.
- **18.5** Panel `/admin/conversaciones` (tomar el control, escribir, devolver al bot) y simulador que emite entrantes firmados.
- **18.6** E2E del bot y `docs/whatsapp-bot.md`.

## Pendiente de despliegue (no es código)

Aplicar las migraciones `20261201000100` a `20261201000500` en Supabase de la nube; cargar `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` y `PUBLIC_WEB_URL` en Vercel (los secretos los escribe el usuario); registrar el webhook en el panel de Meta; dar de alta la fila de `whatsapp_numbers`; crear y esperar la aprobación de la plantilla `erp_bridge_reanudar_chat`.
