# Pedir por WhatsApp (bot)

Un cliente le escribe al número de WhatsApp de la tienda y hace su pedido tocando botones y listas: categorías → producto → cantidad → resumen → confirmar. Es **otro canal de entrada** del mismo sistema: el pedido baja al ERP como borrador igual que el de la web. Es un producto distinto de los [avisos por WhatsApp](whatsapp.md) (esos avisan de un evento; este conversa).

El bot es **determinista y de preguntas cerradas**, sin IA: la gente que escribe sabe poco de tecnología y escribir es opcional (se puede buscar un producto escribiendo su nombre).

## Qué puede hacer

- Ver categorías y productos con **su** precio (lista y tramo del cliente), en USD y en Bs.
- Armar un pedido, quitar líneas y confirmar. La API lo crea como cualquier pedido web.
- Consultar el estado de sus últimos pedidos.
- Pasar a una persona: al escribir «asesor» o «humano», tras dos mensajes seguidos que no entiende, o si el pedido supera el crédito.

## Quién puede escribir

| Quien escribe | Qué recibe |
|---|---|
| **Comprador B2B** (su teléfono está registrado con consentimiento en `notification_recipients`) | El bot completo, con su lista de precios y su límite de crédito. |
| **Consumidor final** (solo si la tienda activa `allow_consumers`) | Se da de alta por el chat con su nombre. Sus pedidos son reservas **sin crédito** a nombre del cliente genérico «consumidor final» del ERP, con su nombre y teléfono en el pedido; paga en la tienda al retirarlos. |
| **Desconocido** (la tienda no admite consumidores) | Una respuesta fija con el enlace a `/registro`. No se crea nada. |
| **Número en más de una cuenta** | Una respuesta fija y pasa a una persona. |

Contestar a quien escribe primero es válido (abre la ventana de 24 h). Lo que sigue **prohibido** es el aviso proactivo sin consentimiento: un consumidor final nunca entra en `notification_recipients` y no recibe avisos.

## Regla de oro

El cliente solo manda **ids de opciones y cantidades**; el bot guarda SKU y cantidades, **nunca precios**. El precio, el total y el crédito los decide la API (`PricingService` y la validación de crédito al crear el pedido). El pedido es idempotente por el id del mensaje de WhatsApp que lo confirmó (`web_orders.source_ref`): un mensaje reintentado o reprocesado no lo duplica.

## Cómo fluye un mensaje

```
Meta ──POST firmado──▶ /v1/webhooks/whatsapp ──▶ whatsapp_inbound (UNIQUE wa_message_id)   responde 200 enseguida
                                                        │
        tick cada 10 s (pg_cron) o disparo inmediato    ▼
                                         InboundProcessor: reclama → decide (motor) → cierra
                                                        │  (estado, respuestas y marca de hecho: UNA transacción)
                                                        ▼
                                              whatsapp_outbound (UNIQUE inbound_id, seq)
                                                        │
                                                        ▼
                                  OutboundSender: de uno en uno y en orden por teléfono ──▶ Cloud API
```

- **Webhook** (`apps/api/src/whatsapp-bot/whatsapp-webhook.controller.ts`): `GET` verifica con `hub.challenge`; `POST` exige la firma `X-Hub-Signature-256` sobre los **bytes exactos** del cuerpo (la app se crea con `rawBody: true`). Sin `WHATSAPP_APP_SECRET` y `WHATSAPP_VERIFY_TOKEN` la ruta no existe (404). Una firma inválida da 401 y no deja rastro.
- **Organización:** sale del número que recibió el mensaje (`whatsapp_numbers.phone_number_id`), no de una variable global: sirve un número de la plataforma, uno por tienda o la cuenta de Meta de cada tienda. 1 número = 1 organización.
- **Estado de la conversación** vive en la base (`whatsapp_conversations`): la API en Vercel no tiene memoria entre peticiones.
- **Tick** `POST /v1/internal/tick/whatsapp` (con el secreto interno): contesta lo entrante y envía lo pendiente. Es la red de seguridad del disparo inmediato.

## Envío: la ventana de 24 h

WhatsApp solo deja escribir con texto libre (y botones o listas) durante las 24 h siguientes al **último mensaje del cliente**. Fuera de esa ventana solo se admite una plantilla aprobada.

| Quién escribe | Dentro de la ventana | Fuera de la ventana |
|---|---|---|
| **El bot** | Contenido (texto, botones o lista) | **Caduca**: el bot nunca reabre una conversación. Una respuesta que lleva más de 15 min en cola también caduca (un menú de hace horas ya no sirve). |
| **Una persona de la tienda** | Texto libre | Sale la plantilla `erp_bridge_reanudar_chat` (*«Tienes un mensaje nuevo de {{1}}. Responde a este mensaje para continuar la conversación.»*) y **el texto NO se entrega**; el panel lo avisa. Cuando el cliente responde, se abre otra ventana. |

La plantilla se crea con `scripts/whatsapp-create-templates.cjs` (dentro del envoltorio de secretos) y hay que esperar su aprobación en Meta. Se puede cambiar con `WHATSAPP_REOPEN_TEMPLATE` y `WHATSAPP_REOPEN_LANGUAGE`.

Garantías del envío: los mensajes de un teléfono salen **de uno en uno y en orden**; un fallo transitorio se reintenta con espera creciente (5 s, 10 s… hasta 5 min, respetando `Retry-After`) y detiene lo siguiente de ese teléfono para no desordenar; uno permanente (token vencido, plantilla inexistente, número inválido) cierra solo ese mensaje. Es «al menos una vez»: si la función muere justo entre el envío y el registro, el mensaje puede salir otra vez (un menú repetido no hace daño).

## Límites por teléfono (anti-abuso)

| Variable | Por defecto | Qué hace |
|---|---|---|
| `WHATSAPP_BOT_PHONE_LIMIT` | 30 | Mensajes que se atienden por ventana. El siguiente recibe **un** aviso («estás escribiendo muy rápido») y el resto se descarta sin respuesta. |
| `WHATSAPP_BOT_PHONE_WINDOW_MINUTES` | 10 | La ventana de ese límite (se cuenta por orden de llegada: un reintento da el mismo veredicto). |
| `WHATSAPP_BOT_OUTBOUND_PER_HOUR` | 120 | Mensajes del bot a un mismo teléfono por hora; los demás quedan `skipped`. No frena a las personas de la tienda. |

## Atender a una persona (panel)

`/admin/conversaciones` (personal de la tienda): lista de conversaciones (las atendidas por una persona primero) y el hilo de cada una con lo que dijo el cliente, el bot y la tienda.

- **Tomar el control:** el bot deja de contestar a ese teléfono (sigue anotando sus mensajes) y aparece el formulario para escribirle. Hay que tomar el control antes de escribir (409 si no).
- **Devolver al bot:** vuelve al menú sin el pedido a medias.
- Cuando el bot mismo pasa la conversación a una persona (asesor, malentendidos, crédito), aparece como «Atiende una persona» con el motivo. Si la tienda tiene los avisos activados, además **el personal con consentimiento recibe un aviso por WhatsApp** (plantilla `erp_bridge_conversacion_asesor`: quién es el cliente y por qué), una sola vez por traspaso. Cuando una persona toma o devuelve el control desde el panel no se avisa. La plantilla hay que crearla en Meta con `scripts/whatsapp-create-templates.cjs` y esperar su aprobación.
- **Estado de entrega** (Fase 20.1): cada mensaje del bot o de la tienda muestra ✓ enviado, ✓✓ entregado, ✓✓ leído o «⚠ no se entregó» con el código de Meta (p. ej. `131031: Business Account locked`, cuando la cuenta de WhatsApp está restringida: Meta acepta el envío pero no lo entrega).

API (JWT del personal; el teléfono va **sin «+»**): `GET /v1/orgs/:orgId/whatsapp/conversations`, `GET .../:phone`, `POST .../:phone/take`, `POST .../:phone/release`, `POST .../:phone/messages` `{text}`. Un ajeno recibe 404 y un comprador 403.

## Puesta en marcha

1. **Migraciones** `20261201000100` a `20261201000500` aplicadas en Supabase.
2. **Variables de la API** (secretos: las escribe la persona dueña de la cuenta, nunca por el chat; ver [secrets.md](secrets.md)): `WHATSAPP_APP_SECRET` (secreto de la app de Meta), `WHATSAPP_VERIFY_TOKEN` (16+ caracteres), `WHATSAPP_ACCESS_TOKEN` (usuario del sistema), `PUBLIC_WEB_URL` (para el enlace `/registro`).
3. **Meta:** en el panel de la app, WhatsApp → Configuración → Webhook: URL `https://<tu-api>/v1/webhooks/whatsapp`, el mismo token de verificación y suscribirse al campo `messages`.
4. **Número de la tienda:** una fila en `whatsapp_numbers (phone_number_id, org_id)`.
5. **Consumidores finales (opcional):** `whatsapp_settings.allow_consumers = true` y `consumer_customer_id` = el cliente genérico del ERP.
6. **Plantilla de reapertura:** crearla y esperar su aprobación (ver arriba).

## Probarlo sin Meta

El simulador `scripts/whatsapp-sim.mjs` hace de Meta en las dos direcciones:

```
SIM_WEBHOOK_URL=http://localhost:3001/v1/webhooks/whatsapp SIM_APP_SECRET=<el mismo secreto de la API> node scripts/whatsapp-sim.mjs
```

- `POST /__inbound {phoneNumberId, from, text | button:{id,title} | list:{id,title}, id?, badSignature?}` emite un mensaje del cliente, firmado como Meta, hacia el webhook.
- Recibe texto libre, botones y listas con los límites de Meta y **rechaza texto libre fuera de las 24 h** (error 131047); `POST /__window {phone, hoursAgo}` mueve esa ventana.
- `GET /__messages` lista lo que la API envió.

Pruebas: `apps/web/e2e/whatsapp-bot.spec.ts` (conversación completa, duplicado y reproceso, crédito, desconocido, consumidor final y firma inválida) y `whatsapp-panel.spec.ts` (panel). Playwright genera al azar el secreto de la app en cada corrida.

## Límites conocidos

- El estado de entrega de lo que envía el bot (entregado, leído) no se lee.
- Un solo token de Meta para toda la plataforma (`WHATSAPP_ACCESS_TOKEN`); un token por tienda queda para la Fase 19.
- Con la ventana cerrada, el texto de una persona de la tienda no se entrega (solo la plantilla): hay que esperar a que el cliente responda.
- No hay «repetir último pedido».
- Los mensajes multimedia (fotos, audios, ubicación) no se interpretan: el bot explica qué sí entiende.
