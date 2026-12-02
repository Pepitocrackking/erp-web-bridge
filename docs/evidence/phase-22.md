# Evidencia de la Fase 22: pedir sin cuenta, por cédula o RIF

Verificado el 2026-12-02 en la rama `phase-22/pedir-sin-cuenta`, partiendo de `pnpm db:reset` (todas las migraciones desde los archivos sobre una base nueva) y `bash scripts/saint-sandbox.sh reset` (sandbox de Saint en su seed original). No depende de Meta: todo se probó de punta a punta contra el agente real y el sandbox de Saint en Docker.

## Criterios del Gate

| Criterio | Comando | Resultado esperado | Resultado real | Veredicto |
|---|---|---|---|---|
| Una persona sin cuenta pide por `/pedir/<slug>` con una cédula nueva y el borrador llega a Saint con su nombre, cédula y teléfono (agente real contra el sandbox) | `pnpm exec playwright test e2e/public-order-to-erp.spec.ts` (en `apps/web`) | Borrador `B` en `SAPEDIDO` con las notas del pedido | **6 de 6 pasan.** El navegador arma el pedido, el binario del agente (login `erp_agent`) crea el borrador a nombre de `CF0001` (consumidor final) con las notas `Pedido web · María José Pérez · V90123456 · +584121234567 · Paga en la tienda` y la referencia `PW…`; `web_orders.status = synced_to_erp` | OK |
| Con la cédula de un cliente de Saint, el borrador queda a nombre de ese cliente y la respuesta pública no muestra nada de él | mismo archivo, prueba 3; y `apps/api/test/public-orders.int.spec.ts` | Borrador a nombre del cliente; ni nombre, ni código, ni crédito en la página ni en la API | Cédula `j310438182` (minúsculas y sin guiones) → borrador de `C00002` con el precio **público** (no el de su lista); el texto de la página no contiene su nombre, su código ni «crédito»; la API devuelve la misma forma de respuesta para una cédula conocida y una desconocida, también en los errores | OK |
| El abuso se frena: ráfagas, documentos inválidos, enumeración de cédulas y cuerpos enormes, sin crear pedidos de más | mismo archivo, prueba 5; `apps/api/test/public-orders-abuse.int.spec.ts` (21) y `public-client-ip.int.spec.ts` (5) | 429, 400 y 413 sin pedidos creados | Con la misma cédula: 6 pedidos y del 7.º 429 con `Retry-After`; ráfaga de 30 desde una IP: solo entran 5 (límite por IP); documento o teléfono inválidos 400; campo de más 400; cuerpo de 40 KB 413; sin longitud declarada 411; campo trampa lleno: «recibido» sin crear nada; los tres límites contestan el mismo mensaje; las claves de conteo van hasheadas; el registro de la API no lleva cédula, teléfono ni nombre. Mutaciones comprobadas: filtrar la cédula en el log y relajar el límite rompen las pruebas | OK |
| El vendedor hace un pedido a nombre de un cliente desde el panel | `pnpm exec playwright test e2e/public-order-admin.spec.ts` (8) y `apps/api/test/staff-orders.int.spec.ts` (24) | Pedido del cliente con su lista, sin validar crédito, anotando quién lo tomó | El vendedor (rol `staff`) busca al cliente por RIF, agrega harina ×3 y el total es `$ 24,00` (lista mayorista, no los `$ 30,00` del precio base) aunque el crédito del cliente está agotado; queda `channel = staff`, `created_by` = el vendedor y las notas `Pedido tomado por el vendedor · Lo retira el chofer`; un comprador recibe 403 y quien no es de la tienda 404 | OK |
| Lighthouse en `/pedir/<slug>` en teléfono: rendimiento, accesibilidad y buenas prácticas de 90 o más | `MSYS_NO_PATHCONV=1 node scripts/lighthouse-audit.mjs --path /pedir/lh-pedir --categories accessibility,performance,best-practices` (5 corridas) y la misma sin `--categories` (accesibilidad y PWA); tienda de 60 productos, web y API compiladas | Cada categoría ≥ 90 | **Accesibilidad 100, PWA 100, buenas prácticas 100, rendimiento 90, 91, 94, 95 y 91.** (El margen del rendimiento es corto: con 24 productos por página daba 86–91; bajó a 12.) | OK |
| Las tablas fiscales del sandbox de Saint no cambian | mismo archivo `public-order-to-erp.spec.ts`, prueba 6 | Misma huella antes y después | Huella (filas + `CHECKSUM_AGG(CHECKSUM(*))`) de `SAFACT`, `SAITEMFAC`, `SAACXC`, `SACLIE`, `SAPROD` y `SAEXIS` idéntica antes y después de 3 pedidos. Se comprobó que la huella cambia al insertar o modificar una fila (y vuelve al restaurarla). Sin residuos: 48 clientes y 0 pedidos al terminar | OK |

## Verificación completa

| Comando | Resultado |
|---|---|
| `pnpm db:reset` y `bash scripts/saint-sandbox.sh reset` | migraciones desde los archivos; sandbox en su seed |
| `bash scripts/validate-workflow.sh` | OK |
| `pnpm install --frozen-lockfile` | lockfile al día |
| `pnpm format:check` y `pnpm lint` | sin avisos ni errores |
| `pnpm build` | 3 tareas, todo bien |
| `pnpm test` | shared-types 212, web 348, API 744; todo pasa |
| `pnpm test:db` | 134 de 134 (RLS, rol `erp_api`, ajustes y canales de la Fase 22) |
| `pnpm test:scripts` | 50 de 50 |
| `go vet`, `gofmt -l`, `go test -race ./...` (en `packages/erp-agent`) | sin cambios de formato, 20 paquetes ok (el código de Go no cambió en esta fase) |
| `pnpm exec playwright test` (en `apps/web`, tras `pnpm db:reset`) | **161 pasan, 6 saltadas, 0 fallan** (código de salida 0, 12,0 min) |
| `pnpm audit` | sin vulnerabilidades conocidas (se añadió `qrcode`) |

## Qué se encontró y se corrigió durante la fase

- **El límite por IP no sirve si la página llama a la API desde su servidor** (todos los visitantes de una tienda compartirían la IP del servidor de Next y su cupo). Se añadió `ClientIpThrottlerGuard`: con `WEB_FORWARD_SECRET` (el mismo valor en la API y en la web) la web manda la IP del visitante y el cupo es por persona; solo se acepta en `/v1/public/*`, con el secreto correcto y una IP válida. Probado con secreto bueno, malo, ausente, corto e IP mal formada.
- **Nombre, apellido y teléfono se piden siempre**, aunque la cédula exista, para que la API no sea un oráculo de qué cédulas son clientes (la regla de 22.2 «mensajes sin revelar si un documento existe» lo exige).
- **El rendimiento de `/pedir` oscilaba (86–91) con 24 productos por página**; con 12 queda en 90–95. El LCP real observado es ~250 ms; el ~3 s de Lighthouse es una estimación simulada que `/login` también tiene.
- **`favicon.ico` daba 404 en todas las páginas** (contaba como error de consola y restaba a «buenas prácticas»): `app/layout.tsx` declara ahora sus iconos.
- **`scripts/lighthouse-audit.mjs`** acepta `--path` y `--categories`. En Git Bash hay que usar `MSYS_NO_PATHCONV=1` o la ruta se convierte en `C:/Program Files/Git/...`.
- **Carrera preexistente en `e2e/whatsapp.spec.ts` (Gate 14, «un fallo transitorio se reintenta…»)**, que falló una vez en la primera corrida completa y pasó 10 de 10 dos veces en aislado y 46 de 46 junto a las pruebas nuevas. Causa: tras pulsar «Reintentar» el aviso queda pendiente con una plantilla inexistente y la prueba lo corregía después con un `UPDATE`; si el despachador (cada 2 s) lo tomaba en medio, fallaba otra vez con 132001, ya no estaba `pending` y nunca salía. Se corrige el nombre de plantilla del aviso fallido **antes** de reintentar. Después: 3 corridas del archivo y una completa en verde. No toca código del producto.

## Pendiente de despliegue (no es código)

Migraciones `20261202000100` y `20261202000200` en la nube (con `pg` directo), `WEB_FORWARD_SECRET` en `secrets.env` y en Vercel (API y web, el mismo valor) y redesplegar ambas. Ver `docs/pedidos-publicos.md`, «Para quien despliega».

## Sin credenciales en el repositorio

Revisión del diff `main...HEAD` (61 archivos): no hay literales de clave, token ni contraseña. Los secretos de las pruebas se generan al azar en cada corrida (`randomBytes`/`randomUUID`). La nube y el CI corren gitleaks sobre todo el historial.
