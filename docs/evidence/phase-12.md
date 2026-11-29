# Evidencia: Fase 12 (OdooAdapter)

Rama `phase-12/odoo-adapter`. Verificado el 2026-11-29 desde un estado limpio: `docker compose --profile odoo down -v` (borra también el volumen de Saint), `bash scripts/odoo-sandbox.sh up` y `bash scripts/saint-sandbox.sh up` desde cero, `pnpm db:reset` (base recreada con todas las migraciones y el seed), `pnpm build` y la pila local completa de Supabase.

## Criterios del Gate 12

| Criterio | Comando | Resultado esperado | Resultado real | Veredicto |
|---|---|---|---|---|
| E2E: catálogo sincronizado desde Odoo y pedido web convertido en presupuesto borrador; ningún documento confirmado ni factura | `pnpm exec playwright test e2e/orders-to-odoo.spec.ts` en `apps/web` (parte de `pnpm e2e`); agente real (binario Go) con el usuario restringido `erp_agent`, API y panel reales y Odoo 17 en Docker | Catálogo en la nube igual al de Odoo; el pedido queda como `sale.order` en `draft`; sin facturas, entregas ni documentos no borrador | Pasa. Sincroniza **311 productos (297 activos)** y **48 clientes**, P00001 = 2,09 / 264 / BEBIDAS; el comprador pide 2 uds y el panel pasa de «Pendiente de enviar al ERP» a «Enviado al ERP» con la referencia (`S` + 5 dígitos) sin recargar; en Odoo: presupuesto `draft`, `invoice_status = no`, el cliente del pedido, total = total web (2 decimales), un renglón de 2 uds con el SKU; **facturas y entregas antes = después**; 0 presupuestos no borrador con ese id. Reintento tras «perder» la confirmación: log «el presupuesto ya existía», 1 solo presupuesto. Con el usuario `admin` de Odoo: «pedidos detenidos», el pedido sigue `pending_sync` y no se crea nada | ✅ |
| Las pruebas de aislamiento de escritura pasan también para Odoo | `ODOO_TEST_URL=http://localhost:18069 go test -race -count=1 ./internal/erp/odoo/` (y las unitarias sin sandbox) | La lista blanca rechaza todo lo que no sea lectura o el `create` acotado; Odoo mismo niega la escritura al usuario del agente; un usuario con permisos de más no pasa la verificación | Pasa. `guard_test.go`: **21 llamadas vedadas** rechazadas antes de salir por la red (write, unlink, `action_confirm`, `action_cancel`, `_create_invoices`, `account.move.action_post`, crear factura/cliente/renglón suelto, `copy`, métodos privados, create en lote, `state` en el create, campos no permitidos, renglones que enlazan, editan o borran); el servidor falso no recibe ni un solo inicio de sesión. Contra Odoo real (`TestSandboxOdooNiegaLoQueLaListaBlancaYaNiega`): `erp_agent` es rechazado con AccessError al escribir en `res.partner` (write y create), `product.product`, `account.move`, `stock.quant` y `res.users`, no cambia el nombre del cliente y no puede borrar su presupuesto. `TestSandboxAislamientoDeEscritura`: `erp_agent` pasa; `admin` y un vendedor normal («Ventas / Usuario») dan `UnsafeLoginError`. Verificado por mutación: añadir `write` a los métodos de lectura rompe `TestGuardVedaTodoLoDemas` y `TestClienteNoEnviaLoVedado` | ✅ |

## Verificación completa

| Comprobación | Resultado |
|---|---|
| `bash scripts/validate-workflow.sh` | RESULTADO: OK |
| `pnpm build` | código 0 |
| `pnpm lint` / `pnpm format:check` | código 0 / código 0 |
| `pnpm test` | shared-types **132**, web **123**, API **302**, todo en verde (esta fase no toca TypeScript de la API) |
| `pnpm test:db` (RLS) | **68** pasaron, 0 fallos |
| `pnpm test:scripts` | **16** pasaron |
| `go build`, `go vet`, `gofmt -l` en `packages/erp-agent` | código 0 / código 0 / vacío |
| `go test -race -count=1 ./...` con `ODOO_TEST_URL`, `SAINT_TEST_DSN` y `SAINT_AGENT_TEST_DSN` | 18 paquetes `ok` (nuevo: `internal/erp/odoo`, 5 pruebas contra Odoo real + 17 unitarias; `internal/erp/saint` también contra su sandbox) |
| `pnpm e2e` (`apps/web`) | **75 pasaron**, 6 saltadas (las de siempre), 6,5 min; incluye `orders-to-odoo.spec.ts` y `orders-to-erp.spec.ts` (Saint) contra sus sandboxes reales |

### Un fallo encontrado y corregido durante el Gate

Al levantar el sandbox de Odoo desde cero, `scripts/odoo-sandbox.sh up` terminó con «Odoo no respondió» aunque Odoo ya estaba sirviendo (200 en sus registros). Causa: el script exporta `MSYS_NO_PATHCONV=1` y `curl -o /dev/null` recibía la ruta sin convertir, así que `curl` fallaba al abrir la salida (código 23) y la espera nunca terminaba bien. Se cambió a `>/dev/null` y se añadió `--max-time 5`. Un estado «que ya estaba andando» no lo habría descubierto.

## Qué se entregó

- **Sandbox (12.1):** perfil `odoo` del `docker-compose.yml` (PostgreSQL 16, `odoo-init` que crea la base `ODOO_DEMO` con Ventas, Inventario y Facturación sin datos de demostración, y Odoo 17.0 en el puerto 18069); `scripts/odoo-sandbox.sh` y `.ps1` (`up|seed|reset|status|down`); `infra/odoo-sandbox/tools/seed.mjs` carga **los mismos datos que Saint** (311 productos con existencias, 10 categorías, 48 clientes con límite y saldo en una factura publicada, 2 archivados) con el catálogo compartido `infra/saint-sandbox/tools/catalog.mjs` (el `02-seed.sql` de Saint no cambió) y crea el usuario restringido `erp_agent` (grupo propio «ERP Bridge Agent»: leer, crear y modificar `sale.order` y renglones, sin borrar; más «Show Accounting Features - Readonly» solo para leer el saldo).
- **Lectura (12.2):** `internal/erp/odoo` (`rpc.go` cliente JSON-RPC con reintento de sesión, `mapping.go` mapeo YAML estricto con identificadores validados, `adapter.go` lectura paginada de productos y clientes con normalización: `false` = vacío, many2one → nombre, existencia negativa → 0, archivados como inactivos, SKU o código repetido = error). Mapeo en `infra/odoo-sandbox/mapping.odoo.yaml`. `erp.type: odoo` en `agent.yaml` (`erp.odoo.url|database|login|password|mapping_file`, `ERP_AGENT_ODOO_PASSWORD`).
- **Presupuestos en borrador (12.3):** `orders.go` (`CreateOrderDraft`: idempotente por `client_order_ref`, cliente y SKU validados y rechazo permanente con motivo, un solo `create` con renglones, precio fijado por la API, nota escapada con pedido y tasa), `guard.go` (lista blanca), `permissions.go` (`VerifyWriteIsolation` con `check_access_rights` sobre los modelos protegidos del mapeo).
- **Configuración y documentación (12.4):** `docs/odoo.md` (qué hace, sandbox, conectar un Odoo real, tres capas de seguridad, idempotencia y rechazos, límites), `agent.example.yaml`, READMEs y `.env.example`.
- **Decisiones (aplicadas sin preguntar por la autorización del usuario del 2026-11-29):** Odoo Community 17 por `/jsonrpc`; el usuario del agente no es administrador y se verifica en vivo; los productos del sandbox no llevan impuestos para que el total del borrador coincida con el web; las listas de precios de Odoo no se sincronizan (los precios por lista se gestionan en el panel).
