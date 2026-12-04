# Evidencia de la Fase 24: rediseño visual de la tienda

Verificado el 2026-12-04 en la rama `phase-24/storefront-redesign`, partiendo de `pnpm db:reset` (migraciones desde cero) y con la web y la API compiladas (`next build` + `next start`). No cambia ninguna regla de negocio, API ni base de datos: solo la parte que ve el cliente.

## Antes y después

| Pantalla | Antes | Después |
|---|---|---|
| Entrar | `phase-24/antes-login.png` | `phase-24/despues-login.png` |
| Catálogo del comprador | `phase-24/antes-catalogo.png` | `phase-24/despues-catalogo.png` |
| Carrito | `phase-24/antes-carrito.png` | `phase-24/despues-carrito.png` |

Lo pedido, resuelto así: las **categorías** viven en una **hamburguesa en la esquina superior izquierda** que abre un panel lateral; el **buscador** filtra **mientras se escribe** (espera 350 ms, sin Enter); el **carrito** es un **icono de color con el número**, sin la palabra (su nombre accesible sigue siendo «Carrito, N productos»); el menú de cuenta (pedidos, avisos, panel, solicitudes, empresa y «Salir») es un desplegable. Tarjetas con imagen o marcador, categoría, precio en USD y Bs, existencias, cantidad con «−/+» y «Agregar».

## Criterios del Gate

| Criterio | Comando | Resultado esperado | Resultado real | Veredicto |
|---|---|---|---|---|
| Categorías solo en la hamburguesa (arriba a la izquierda) y el panel se opera con teclado | `pnpm exec playwright test e2e/catalog.spec.ts e2e/public-order.spec.ts` (en `apps/web`) | Posición de la hamburguesa, Tab atrapado, Esc cierra, foco de vuelta | Pasan (hamburguesa a la izquierda de la marca; abrir con Enter, Esc cierra y el foco vuelve al botón; elegir una categoría filtra y cierra) | OK |
| Escribir filtra sin Enter; borrar devuelve todo; la categoría se conserva | mismos archivos | El resultado cambia solo con teclear | Pasan (la URL cambia a `?q=` sin pulsar nada; al borrar vuelve el catálogo completo; la categoría elegida se conserva al buscar) | OK |
| El carrito es un icono de color con número y sin la palabra a la vista | mismos archivos y `test/store-header.spec.tsx` | Sin texto «Carrito» visible; `aria-label` con el nombre | Pasan; contador oculto en 0 y «99+» por encima de 99 | OK |
| Sin desbordes horizontales a 360 px y cabecera usable | `e2e/a11y-mobile.spec.ts` | Sin scroll lateral; «Categorías», «Mi cuenta» y «Buscar» alcanzables y de al menos 28 px de alto | Pasan | OK |
| Lighthouse: accesibilidad ≥ 90 y PWA 100 en las pantallas rediseñadas; sin errores de consola ni CSP | `node scripts/lighthouse-audit.mjs` y `MSYS_NO_PATHCONV=1 node scripts/lighthouse-audit.mjs --path /pedir/demo` | ≥ 90 y 100 | **Accesibilidad 100 y PWA 100 en las 9 pantallas y en `/pedir/demo`; buenas prácticas 100** (`phase-24-lighthouse*.json`). Sin errores de consola ni de CSP | OK |
| Suites completas en verde | ver abajo | 0 fallos | ver abajo | OK |

## Suites (código final, tras `pnpm db:reset`)

| Suite | Resultado |
|---|---|
| E2E completa (`apps/web`, `pnpm exec playwright test`) | **166 pasan, 6 saltadas, 0 fallan** (12,5 min) |
| Web unitarias (jest) | 379 pasan en 25 suites (`store-header.spec.tsx` aporta 25 pruebas) |
| API | 750 pasan |
| `shared-types` | 212 pasan |
| RLS y rol de API (`pnpm test:db`) | 134 pasan |
| Scripts (`pnpm test:scripts`) | 62 pasan |
| `pnpm lint`, `pnpm build`, `pnpm format:check` | sin errores |

## Hallazgo honesto: rendimiento de `/pedir/<tienda>`

La Fase 22 midió el rendimiento de esa pantalla en 90–95. Con el rediseño **baja** (el Gate de esta fase no lo exige, pero es una regresión real). Comparación A/B en la misma máquina, el mismo día y las mismas condiciones (compilación de producción de `main` contra la de esta rama; esta máquina estaba hoy más lenta: `/login`, que no cambió de peso, dio 87 en vez de 100):

| Compilación | Rendimiento | TBT | Elementos del DOM |
|---|---|---|---|
| `main` (antes del rediseño) | 84, 86, 86, 90, 91 | 210–440 ms | 225 |
| Esta rama (después de aligerar las tarjetas) | 66–80 | 500–990 ms | 513 (medido antes de quitar los iconos de las tarjetas) |

Causa: el JavaScript transferido es el mismo (≈ 265 KB), pero la página trae el doble de elementos y de componentes de cliente (cabecera con buscador, panel de categorías, menú de cuenta y, por cada tarjeta, el selector de cantidad con tres controles), y la hidratación ocupa más tiempo del hilo principal. Ya se hizo lo barato: el marcador de imagen es componente de servidor, y el «−/+» y el botón «Agregar» de las tarjetas ya no llevan iconos SVG. Queda en el backlog (hidratar la cabecera y el selector bajo demanda, o menos tarjetas por pantalla en teléfono). El ~3 s de LCP de Lighthouse es una estimación simulada que `/login` también tiene.
