# Evidencia: Fase 10 (Precios escalonados y listas de precios)

Rama `phase-10/tiered-pricing`. Verificado el 2026-11-29 con `pnpm db:reset` (base recreada con todas las migraciones y el seed), `pnpm build` y la pila local completa de Supabase.

## Criterios del Gate 10

| Criterio | Comando | Resultado esperado | Resultado real | Veredicto |
|---|---|---|---|---|
| E2E: dos clientes con listas distintas ven y pagan precios distintos; un tramo de volumen cambia el total | `pnpm exec playwright test e2e/pricing.spec.ts` en `apps/web` (parte de `pnpm e2e`) | El mayorista (L2) ve 4,23 y sus tramos; el distribuidor (L3) ve 3,85; 10 unidades cobran el tramo | Pasa. L2: 9 uds = $ 38,07 → 10 uds = $ 40,20 (tramo 4,02, «ahorras $ 0,21», «Compra 40 más y paga $ 3,81») → 50 uds = $ 190,50, sin siguiente. L3: 10 uds = $ 36,60 y 9 uds = $ 34,65 por la API, guardado en `web_orders.items` con `unit_price_usd` 3,66 | ✅ |
| La API recalcula y rechaza un precio manipulado desde el cliente | mismo spec («la API recalcula el precio…») y `apps/api/test/orders.int.spec.ts` | 400 con `unit_price_usd`, `price`, `total_usd` o `price_list_id` en el cuerpo; no se crea ningún pedido | Pasa: 4 cuerpos manipulados dan 400 y el conteo de pedidos del cliente no cambia. Con el cuerpo válido el servidor fija el precio (44 pruebas de pedidos, 3 nuevas de tramos y crédito) | ✅ |
| RLS: un cliente no ve listas ni tramos ajenos | `pnpm test:db` (7 pruebas nuevas de tramos, 64 en total) y el spec E2E «RLS: un comprador solo ve la lista y los tramos de la suya» | El comprador solo recibe su lista y los tramos de ella; pedir los de otra lista da `[]`; no puede escribir | Pasa: `price_lists` devuelve solo L2; todos los tramos son de L2; `price_list_id=eq.<L3>` devuelve `[]`; el INSERT de un tramo es rechazado y no deja filas | ✅ |

## Verificación completa

| Comprobación | Resultado |
|---|---|
| `bash scripts/validate-workflow.sh` | RESULTADO: OK |
| `pnpm build` | código 0 |
| `pnpm lint` / `pnpm format:check` | código 0 / código 0 |
| `pnpm test` | shared-types **125**, web **116** (10 suites), API **293** (17 suites), todo en verde |
| `pnpm test:db` (RLS) | **64** pasaron, 0 fallos (7 nuevas de tramos; las guardas estructurales cubren la tabla nueva: RLS activo, `anon` sin privilegios) |
| `pnpm test:scripts` | 11 pasaron |
| `go test -race ./...`, `go vet`, `gofmt -l` en `packages/erp-agent` | todo ok (el agente no cambió) |
| `pnpm e2e` (`apps/web`) | **70 pasaron**, 6 saltadas (las de siempre: capturas sin `SCREENSHOTS=1` y similares) |

### Un fallo encontrado y corregido durante el Gate

La primera corrida completa de `pnpm e2e` dio 2 fallos en `cart.spec.ts`. No eran una regresión: esos E2E suponían 10 × 4,23 = 42,30, pero con la función nueva 10 unidades ya alcanzan el primer tramo (4,02) y cuestan 40,20. Se actualizaron los importes esperados (40,20; 80,40 con 20 unidades; Bs. 1.467,30) y la segunda corrida completa quedó en verde. Mismo comportamiento que la API: el tramo baja el unitario.

### Otro hallazgo, corregido en la tarea 10.4

En `/admin/precios`, tras elegir una lista con el enlace «Precios y tramos», el `<select>` del formulario «Elegir lista» seguía en «Elige una lista…» (React no relee `defaultValue` en un elemento que sobrevive a una navegación blanda) y «Ver» perdía la selección. Lo detectó el E2E del panel; se corrigió con una `key` que remonta el formulario.

## Qué se entregó

- **Datos (10.1):** migración `20261127000200_price_tiers.sql`: `product_price_tiers` (`org_id`, `product_id`, `price_list_id`, `min_quantity > 0`, `price_usd >= 0`, un tramo por umbral, claves foráneas compuestas contra otro tenant, `ON DELETE CASCADE`), RLS igual que `product_prices` (el personal ve todo, el comprador solo su lista, los administradores gestionan). La asignación cliente → lista ya existía (`b2b_customers.price_list_id`, UPDATE solo para administradores). El seed trae tramos (desde 10 unidades −5 %, desde 50 −10 %) para 10 productos y las 3 listas.
- **Motor (10.2):** `packages/shared-types/src/pricing.ts` (`resolveUnitPrice`, función pura; 14 pruebas): precio de la lista o base; el tramo de mayor umbral que no pase de la cantidad (inclusive) lo reemplaza; devuelve también el siguiente tramo y cuántas unidades faltan. La API lo usa vía `PricingService` (`apps/api/src/pricing/`; 9 pruebas de integración contra Postgres real).
- **Pedidos y carrito (10.3):** la API crea pedidos con el motor (total en centavos con `lineTotalUsd`/`sumUsd`) y guarda el precio aplicado por línea; la web cotiza con el mismo motor (`resolveRowPrice`, `buildQuote`), con el carrito consultando `product_price_tiers` por PostgREST bajo RLS.
- **Panel (10.4):** `/admin/precios` (solo owner/admin): listas (crear, renombrar, borrar con sus precios y tramos), lista de cada cliente, precio por lista y tramos por producto. Validación: un tramo no puede costar más que la lista y el precio no puede subir al aumentar la cantidad.
- **Catálogo y carrito (10.5):** tarjetas con los tramos del comprador; carrito con «Precio por volumen: ahorras $ X por unidad» y «Compra N más y paga $ Y c/u».

## Decisiones (resueltas con el usuario, no volver a preguntar)

1. Las listas y los tramos se gestionan solo en el panel; el agente Go sigue sincronizando únicamente `products.price_usd`.
2. Los tramos pertenecen a una lista. Un cliente sin lista paga el precio base y sin tramos.

## Limitaciones conocidas

- El agente no sincroniza precios por lista: vienen del seed o del panel.
- El panel muestra hasta 50 clientes y 20 productos por búsqueda (sin paginación).
- Un tramo nuevo se valida contra el precio de la lista en ese momento; si luego se baja el precio de la lista por debajo de un tramo existente, el panel no lo vuelve a validar (el motor igual aplica el tramo).
