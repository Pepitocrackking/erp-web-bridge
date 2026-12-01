# Avisos por WhatsApp

El puente avisa por WhatsApp cuando pasa algo que importa, **solo a quien dio su consentimiento**, y **nunca envía un
mensaje real sin credenciales** de quien opera la plataforma. Para probar y para demos hay un simulador local de la
Cloud API de Meta: nada sale a internet.

## Qué avisa

| Evento | Quién lo recibe | Plantilla (nombre por defecto en Meta) |
|---|---|---|
| Pedido recibido | el comprador (de ese cliente) y el personal | `erp_bridge_pedido_recibido`, `erp_bridge_nuevo_pedido` |
| Pedido enviado al ERP | el comprador | `erp_bridge_pedido_en_erp` |
| Pedido rechazado por el ERP | el comprador (sin detalles internos) y el personal (con el motivo) | `erp_bridge_pedido_rechazado`, `erp_bridge_pedido_error` |
| Acceso aprobado | solo quien pidió el acceso (si dio su teléfono y su consentimiento al pedirlo) | `erp_bridge_acceso_aprobado` |
| Agente sin conexión | el personal, **una vez por caída** | `erp_bridge_agente_sin_conexion` |
| El bot pasa un chat a una persona | el personal, **una vez por traspaso** | `erp_bridge_conversacion_asesor` |

El texto de cada plantilla (los `{{n}}` son los datos que se rellenan) está en `packages/shared-types/src/notifications.ts` y
se muestra en `/admin/notificaciones`: es lo que hay que crear y enviar a aprobar en Meta.

## Cómo funciona

```
 pasa algo ──► trigger de la base ──► notification_events ──► NotificationsService (API, cada 10 s)
 (pedido, acceso)   (idempotente)       (UNIQUE org+tipo+hecho)        │
 agente sin conexión (la API) ─────────────────────────────────────────┤  1. un mensaje por destinatario con consentimiento
                                                                       │  2. envía lo pendiente por el Notifier
                                                                       ▼
                                          notification_outbox ──► WhatsApp Cloud API (o el simulador)
                                          (UNIQUE evento+plantilla+teléfono)   reintentos, caducidad, registro
```

- **Una sola vez.** El mismo hecho no genera dos eventos (`UNIQUE (org_id, type, ref)`) y el mismo evento no encola dos
  veces el mismo aviso al mismo teléfono (`UNIQUE (event_id, template_key, phone)`). Varias instancias de la API pueden
  correr a la vez: cada paso reclama sus filas con `FOR UPDATE SKIP LOCKED`.
- **Sin consentimiento no se envía.** Un destinatario es una fila de `notification_recipients` con `consent_at` y sin
  `revoked_at`. Sin fila no hay mensaje. El consentimiento se vuelve a mirar **al enviar**: si lo retiró mientras el aviso
  esperaba, queda `skipped`. Retirarlo no borra el registro (queda constancia de cuándo lo dio y lo retiró).
- **Apagado por defecto.** Los avisos de una organización se activan en `/admin/notificaciones`. Con ellos apagados no se
  anota ningún evento, y al encenderlos **no** se envía lo anterior.
- **Reintentos.** Fallo transitorio (red, 5xx, límite de envíos): espera 30 s, 1, 2, 4 min… (tope 1 h; respeta
  `Retry-After`) hasta `WHATSAPP_MAX_ATTEMPTS` (5). Fallo permanente (plantilla inexistente, número inválido, token vencido):
  queda `failed` de inmediato. Un aviso que no sale en `WHATSAPP_EXPIRE_HOURS` (24) caduca: un «pedido recibido» de ayer ya no sirve.
  El administrador reencola un fallido o caducado con «Reintentar» (`retry_notification`).
- **Sin credenciales, nada sale.** Si la API no tiene `WHATSAPP_PHONE_NUMBER_ID` y `WHATSAPP_ACCESS_TOKEN`, los avisos esperan en la
  cola (y caducan) y el panel lo dice.

## Poner en marcha (quien opera la plataforma)

1. En Meta for Developers: una app con el producto **WhatsApp**, un número emisor y un **token de sistema** con el permiso
   `whatsapp_business_messaging`. Anota el *Phone number ID*.
2. En el administrador de WhatsApp, crea y envía a aprobar las plantillas de la tabla de arriba (categoría *Utility*, idioma
   `es`), con el texto exacto de `/admin/notificaciones`. Si Meta te obliga a otro nombre, cámbialo en el panel.
3. Define en el entorno de la API (nunca en el repositorio ni en la base):

   ```
   WHATSAPP_PHONE_NUMBER_ID=<phone number id>
   WHATSAPP_ACCESS_TOKEN=<token de sistema>
   ```

   Opcionales (ver `.env.example`): `WHATSAPP_API_BASE`, `WHATSAPP_CHECK_INTERVAL_SECONDS`, `WHATSAPP_MAX_ATTEMPTS`,
   `WHATSAPP_EXPIRE_HOURS`, `WHATSAPP_OFFLINE_AFTER_SECONDS`, `WHATSAPP_TIMEOUT_MS`, `WHATSAPP_SCHEDULER=false`.
4. Cada organización entra en **Panel → Avisos por WhatsApp**: activa los avisos, ajusta las plantillas y registra al personal
   (el administrador confirma que la persona aceptó recibir avisos).
5. Los compradores dan su consentimiento ellos mismos: al **pedir acceso** (campos opcionales de teléfono y consentimiento) o
   después en **Catálogo → Avisos por WhatsApp**, donde también lo retiran.

El proveedor sandbox de Meta solo escribe a números de prueba verificados: úsalo para el primer envío real antes de pasar a producción.

## Probar sin Meta

```
node scripts/whatsapp-sim.mjs            # simulador en http://127.0.0.1:3997/v21.0 (token sim-token, número SIM_PHONE)
```

y en el entorno de la API: `WHATSAPP_API_BASE=http://127.0.0.1:3997/v21.0 WHATSAPP_PHONE_NUMBER_ID=SIM_PHONE
WHATSAPP_ACCESS_TOKEN=sim-token`. El simulador valida el cuerpo como Meta (token, número emisor, plantilla conocida, número de
parámetros, sin saltos de línea) y ofrece `GET /__messages` (lo recibido, con el texto armado), `POST /__fail`
(`{times, status, code, retryAfter}`) y `POST /__reset`. `pnpm e2e` lo levanta solo y apunta la API hacia él.

- Pruebas: `pnpm test` (proveedor contra un servidor HTTP local, servicio contra Postgres real), `pnpm test:db` (RLS de las
  tablas nuevas, triggers), `pnpm test:scripts` (simulador), `e2e/whatsapp.spec.ts` (10 pruebas de punta a punta).

## Privacidad y seguridad

- Los teléfonos se validan en E.164 (`+584141234567`) y no se adivina el país de un número local.
- En el panel, los teléfonos de los **compradores** y del registro de envíos se muestran enmascarados (`+58414***4567`).
- Un comprador solo lee y cambia **su** fila (RLS); el personal raso no ve los destinatarios; los eventos no se leen desde la API
  de usuarios ni por un administrador; la cola solo la lee un administrador de su organización.
- Los avisos a compradores no llevan detalles internos (el motivo de un rechazo solo va al personal).
- Las credenciales de WhatsApp solo salen del entorno. El repositorio no contiene ninguna (gitleaks en el CI; los ejemplos usan `sim-token`,
  un valor del simulador sin ningún valor).

## Probarlo con Meta de verdad (gratis, número de prueba)

Los pasos están en [secrets.md](secrets.md): token sin pasarlo por un chat, número de prueba, plantillas y el truco del DNS si tu red bloquea Meta.

## Límites conocidos

- Solo mensajes de **plantilla** (los de texto libre exigen que el cliente haya escrito en las últimas 24 h) y solo texto en el
  cuerpo: sin botones, imágenes ni cabeceras.
- No se leen las respuestas ni los estados de entrega (`delivered`, `read`): «Enviado» significa que Meta aceptó el mensaje.
- Un solo número emisor para toda la plataforma; las plantillas se personalizan por organización pero el token es único.
- No hay aviso de «agente de nuevo en línea» (el panel y el webhook sí lo tienen).
- El teléfono de un comprador se registra por comprador; todos los compradores de un cliente reciben los avisos de sus pedidos.
- El formulario de pedir acceso se vacía si el servidor lo rechaza (comportamiento previo de la pantalla): hay que volver a escribirlo.
