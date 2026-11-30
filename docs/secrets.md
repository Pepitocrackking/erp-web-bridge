# Secretos en el desarrollo: tokens y claves sin pasarlos por un chat

Tokens como el de WhatsApp **no se pegan en un chat, un commit, una captura ni un correo**. Dan permiso para actuar en tu nombre y, una vez
escritos en un registro, no se pueden borrar. Esta práctica deja que un asistente (o un script) **use** el secreto sin **verlo**.

## Cómo funciona

1. El secreto vive en un archivo **fuera del repositorio**: `~/.erp-bridge/secrets.env` (en Windows, `C:\Users\<tú>\.erp-bridge\secrets.env`),
   con permisos solo para tu usuario:

   ```
   WHATSAPP_PHONE_NUMBER_ID=...
   WHATSAPP_WABA_ID=...
   WHATSAPP_ACCESS_TOKEN=...
   ```

   Lo escribes tú, con el Bloc de notas. Windows (PowerShell): `icacls $file /inheritance:r /grant:r "$($env:USERNAME):F"`.
2. Los comandos se ejecutan a través de `scripts/run-with-secrets.mjs`, que pasa esas variables al comando y **cambia por `***`** cualquier
   aparición del valor en la salida (también codificado para URL, y aunque llegue partido entre dos trozos):

   ```
   node scripts/run-with-secrets.mjs -- node mi-script.js
   node scripts/run-with-secrets.mjs --env otro.env -- pnpm test
   ```
3. Se niega a correr si el archivo no existe o todavía tiene el texto `PEGA_AQUI_...`.

## Qué protege y qué no

| Protege de | No protege de |
|---|---|
| Que el valor aparezca en un chat, un registro de CI o la salida de un asistente | Quien ejecute comandos **como tu usuario**: puede leer el archivo. No es una caja fuerte |
| Que el valor acabe en el repositorio (vive fuera, y gitleaks vigila el historial) | Un comando que escriba el secreto de forma que no se reconozca (p. ej. dividido o cifrado) |

Por eso importa limitar el daño de antemano:

- **Permisos mínimos.** Un usuario del sistema con rol *Empleado*, solo con la app y la cuenta de WhatsApp de pruebas, y solo los permisos
  `whatsapp_business_messaging` y `whatsapp_business_management`.
- **Vencimiento.** 60 días mejor que «nunca»; se rota con *Generar identificador*.
- **Revocación.** Si crees que se filtró: *Usuarios del sistema → Revocar identificadores* en Meta (surte efecto de inmediato).
- **Un token que se pegó en un chat se da por usado:** se revoca o se deja caducar (el temporal de *API Setup* dura 24 h).

## Si tu DNS bloquea Meta (VPN, filtro de anuncios)

Algunas VPN y filtros devuelven `0.0.0.0` para `graph.facebook.com`. Sin cambiar el DNS de toda la computadora, se puede forzar la IP **solo
dentro de un proceso de Node**:

```
DNS_OVERRIDE="graph.facebook.com=<IP>" node --require ./scripts/dns-override.cjs <programa>
```

La IP sale de `nslookup graph.facebook.com 1.1.1.1`. La verificación TLS no cambia (el certificado se valida contra el nombre). Se combina con el
envoltorio:

```
DNS_OVERRIDE="graph.facebook.com=<IP>" node scripts/run-with-secrets.mjs -- node --require ./scripts/dns-override.cjs apps/api/dist/main.js
```

## Probar WhatsApp real con el número de prueba (gratis)

1. Meta for Developers → app *Business* → caso de uso **Conectar con los clientes a través de WhatsApp** → *Configuración de la API*: anota el
   *Identificador del número de teléfono* y añade tu teléfono como destinatario.
2. Un número de prueba nuevo puede responder `133010 Account not registered`: se registra una vez con
   `POST /<phone-number-id>/register` `{"messaging_product":"whatsapp","pin":"<6 dígitos>"}`.
3. Crea las plantillas de `docs/whatsapp.md` (categoría *Utility*, idioma `es`) y espera su aprobación. También se pueden crear por la API
   (`POST /<waba-id>/message_templates`).
4. Token permanente: *Configuración de la empresa → Usuarios del sistema → Añadir* (rol Empleado), **asigna la app y la cuenta de WhatsApp antes de
   generar el token**, genera el token con esos dos permisos y guárdalo en `secrets.env`. Si el envío dice *Viewer cannot access the provided Paid
   Message Account*, la cuenta no quedó realmente asignada al usuario del sistema: reasígnala (panel o `POST /<waba-id>/assigned_users`) y genera el
   token otra vez.
