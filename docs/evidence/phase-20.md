# Evidencia de la Fase 20: endurecimiento y robustez sin terceros

Verificado el 2026-12-01 en la rama `phase-20/hardening`, partiendo de `pnpm db:reset` (las 26 migraciones aplicadas desde los archivos sobre una base nueva). La fase se abrió porque la Fase 19 espera a Meta (el portfolio quedó restringido ese día) y a un comercio piloto: junta lo que se puede hacer y comprobar sin terceros.

## Criterios del Gate

| Criterio | Comando | Resultado esperado | Resultado real | Veredicto |
|---|---|---|---|---|
| Un mensaje del bot muestra su estado de entrega en el panel (con el simulador) | `pnpm exec playwright test` (en `apps/web`): `e2e/whatsapp-panel.spec.ts` › «Fase 20.1…» | El mensaje pasa de ✓ enviado a «⚠ no se entregó (131031: Business Account locked)», a ✓✓ entregado (que borra el fallo) y a ✓✓ leído, y un «entregado» tardío no retrocede | Pasa. Además: integración del webhook (6 pruebas de estados: fuera de orden, repetidos, otra organización, firma inválida), parser 22, `delivery-status.spec` 3, simulador `/__status` 2 | OK |
| Sin infracciones de CSP en las pantallas principales y Lighthouse sin bajar | `e2e/csp.spec.ts` (6) y `node scripts/lighthouse-audit.mjs` | 0 infracciones en público, comprador (catálogo con Realtime, carrito, pedidos) y administrador (5 pantallas); un manejador en línea inyectado (XSS) no corre y se informa; accesibilidad y PWA ≥ 90 / 100 | Pasa: 0 infracciones; el manejador inyectado queda bloqueado y llega a `/csp-report` (204); Lighthouse **100 de accesibilidad y 100 de PWA en las 9 pantallas** | OK |
| El servicio de Windows arranca con un `agent.yaml` cifrado y no se puede leer en texto plano | `scripts/test-windows-service.ps1` (administrador, UAC aceptado) | El archivo ya no contiene la x-api-key, conserva su ACL, el servicio (LocalService) lo descifra, llega a la API y se recupera de una caída | **28 comprobaciones OK, «TODO OK», código 0**: `config encrypt` cifra, `agent.yaml` sin la clave en texto, ACL idéntica antes y después, `-selftest` carga el archivo cifrado, el log no contiene la clave, latido reciente en la API | OK |
| Rotar la clave del agente no interrumpe la sincronización; la clave vieja deja de valer tras el plazo | Agente de Go real (`-once`, ERP mock) contra la API local + `scripts/agent-key.mjs`; `apps/api/test/agent-key-rotation.int.spec.ts` (9) | Con la clave vieja sincroniza durante el plazo; migra a la nueva sin cortarse; tras `revoke-previous` la vieja es rechazada y la nueva entra | Pasa: original (salida 0) → rotar → vieja aún entra (0) → nueva entra (0) → revocar → vieja rechazada (salida 1, «la API rechazó la x-api-key») → nueva entra (0). Las 9 de integración: plazo, plazo 0, revocar a mano, último uso, doble rotación negada, validaciones, otra organización, organización inactiva, RLS | OK |
| La API funciona con el rol dedicado y no puede tocar lo que no le corresponde | `pnpm test` (API 654 con `erp_api`), `pnpm test:db` (`supabase/tests/api-role.test.mjs`), E2E completo y `scripts/smoke-deployed.mjs` | La API conecta como `erp_api`; DROP, ALTER, TRUNCATE, CREATE, DELETE, leer `auth.users` o `vault`, subirse a `postgres` y tocar la clave del agente fallan | Pasa: los 654 de la API; los 15 de `api-role` (matriz de permisos exacta, ningún DELETE/TRUNCATE, 12 columnas de `organizations`, y como `erp_api` real todo lo anterior falla con «permission denied»); E2E completo 137 pasan, 0 fallan; en la nube, 2 conexiones vivas como `erp_api`, 42 trabajos de `pg_cron` bien, 0 errores de permisos y `smoke-deployed` TODO OK | OK |
| Sin credenciales en el repositorio | revisión del diff `main...HEAD`; el CI corre gitleaks sobre todo el historial | Ninguna credencial | Solo hay la contraseña LOCAL de desarrollo de `erp_api` (`erp_api_local_dev`, en `seed.sql`, `config.ts`, `.env.example` y las pruebas; no es un secreto y no sirve en la nube, donde la contraseña es aleatoria y vive en `secrets.env`/Vercel). Las claves nuevas (rotación) van a un archivo, nunca al registro | OK |

## Verificación completa

| Comando | Resultado |
|---|---|
| `pnpm db:reset` | 26 migraciones desde los archivos |
| `bash scripts/validate-workflow.sh` | OK |
| `pnpm format:check` y `pnpm lint` | sin avisos ni errores |
| `pnpm build` | 4 tareas, todo bien |
| `pnpm test` | shared-types 163, web 297, API 654 (41 suites), todo pasa |
| `pnpm test:db` | 126 de 126 (RLS 111 + rol de la API 15) |
| `pnpm test:scripts` | 50 de 50 |
| `go vet`, `gofmt -l`, `go test -race ./...` (en `packages/erp-agent`) | sin cambios de formato, 20 paquetes ok |
| `pnpm exec playwright test` (en `apps/web`) | **137 pasan, 6 saltadas, 0 fallan** (con la API local conectada como `erp_api`) |
| Nube: `playwright.deployed.config.ts` | 16 de 16 (teléfono y escritorio, con la CSP activa) |
| Nube: `scripts/smoke-deployed.mjs` | TODO OK (agente real con su clave, pedido, confirmación) |

## Qué se hizo

- **20.1 Estados de entrega.** Meta acepta un envío y después avisa por el webhook si se entregó, se leyó o falló (así se descubrió que la cuenta estaba restringida: error 131031). Migración `..0600`, servicio de estados que solo avanza (`failed` < `delivered` < `read`), contrato `ThreadMessage.delivery`, panel con ✓ / ✓✓ / ⚠ y control `/__status` en el simulador.
- **20.2 Aviso a la tienda cuando el bot pasa un chat a una persona.** Migración `..0700` (evento y plantilla `erp_bridge_conversacion_asesor`, trigger que solo reacciona al traspaso del bot). Una sola vez por traspaso; si una persona toma o devuelve el control no se avisa.
- **20.3 CSP con nonce.** Un nonce por petición desde `proxy.ts`, `strict-dynamic`, sin `unsafe-inline` ni `unsafe-eval` en scripts, `connect-src` solo la app y Supabase, informes en `/csp-report`. Concesiones documentadas: estilos con `unsafe-inline` e imágenes `https:`. Hallazgo: Zod 4 prueba `Function("")` al construir cada esquema y eso era una infracción en cada página; se apaga solo en el navegador desde `shared-types`.
- **20.4 DPAPI para `agent.yaml`.** `erp-agent config status|encrypt|decrypt`; ámbito de máquina para que lo lea el servicio como LocalService; conserva comentarios y permisos y comprueba la ida y vuelta antes de escribir.
- **20.5 Rotación de claves.** La clave nueva convive con la anterior durante un plazo (por defecto 24 h); `--grace 0` la revoca al instante; el último uso de la anterior indica si el agente ya migró. Hallazgo de un ensayo: con el archivo de salida ya existente se rotaba sin poder guardar la clave; ahora se guarda primero y se rota después. Guía también para el token de WhatsApp.
- **20.6 Rol `erp_api`.** La API ya no conecta como `postgres`. Matriz de permisos explícita, sin DELETE ni TRUNCATE, `organizations` solo con 12 columnas de estado, una tabla nueva no es visible hasta que una migración lo conceda. En la nube: contraseña aleatoria por `scripts/setup-api-role.mjs`, cargada en Vercel con `vercel-env.mjs --secret-as`.

## Despliegue en la nube de pruebas

Migraciones `..0600` a `..0900` aplicadas; API y web redesplegadas; la API de Vercel conecta como `erp_api`. Para volver atrás: cargar la cadena de administrador como `DATABASE_URL` de la API.

## Pendiente (no es código)

- La plantilla `erp_bridge_conversacion_asesor` hay que crearla en Meta (`scripts/whatsapp-create-templates.cjs`) y esperar su aprobación, cuando la cuenta de WhatsApp se libere. Sin ella el aviso al personal falla en Meta con «plantilla inexistente» y queda en el registro del panel.
- La prueba real del pedido por WhatsApp (el teléfono del usuario ya está registrado como contacto del cliente de pruebas) espera a que Meta levante la restricción del portfolio.
- Una intermitencia que ya existía en `e2e/idle.spec.ts` (cookie de actividad del servidor, cerca de 1 corrida de cada 12): apareció una vez en la corrida completa de la 20.3, también ocurre sin los cambios de la fase, y no volvió a aparecer en las dos corridas siguientes.
