# Evidencia de la Fase 25: portada con las tiendas

Verificado el 2026-12-04 en la rama `phase-25/stores-landing`, partiendo de `pnpm db:reset` (migraciones desde cero) y con la web y la API compiladas. No cambia reglas de negocio ni la base de datos: agrega un endpoint público de solo lectura y la portada.

## Qué hay ahora

`/` ya no es una página de relleno: es la **portada de la plataforma**, con el mismo verde de la tienda. Lista las tiendas que aceptan pedidos sin cuenta (`GET /v1/public/stores`); cada tarjeta lleva a `/pedir/<slug>`, así el cliente natural pide sin ver el login. El mayorista tiene **«Iniciar sesión» arriba a la derecha** en la portada y en la tienda pública; con sesión iniciada la portada ofrece «Mi catálogo». La tienda pública trae «← Todas las tiendas» para volver.

**Ajustes tras la primera revisión (2026-12-04):** (1) los trazos de la tarjeta (franja verde de arriba, borde y círculo de la flecha) se ven **siempre**, y al pasar el ratón se intensifican y se mueven; (2) se quitó de la portada el bloque «¿Eres cliente mayorista?»: «Iniciar sesión» solo está arriba a la derecha y «Crear cuenta» vive dentro del login; (3) fondo con vida pero suave: puntos finos, dos manchas verdes y seis pelotitas que suben y bajan despacio (empiezan unos segundos después de cargar y se quedan quietas con «reducir movimiento»). La primera versión del fondo (capas grandes con máscara y degradados animados) bajaba el rendimiento a ~70, así que se rehízo estático y con capas pequeñas (medido: 0,74–0,88 contra 0,78–0,93 sin fondo; la máquina varía de corrida a corrida).

Capturas (`docs/evidence/phase-25/`): `portada-escritorio.png`, `portada-hover.png` (la tarjeta elevada con la franja verde, el icono girado y la flecha adelantada), `portada-telefono.png`, `tienda-escritorio.png` y `tienda-telefono.png` (la cabecera con «Iniciar sesión» cabe en una fila a 360 px). Antes: `/` era un título y un enlace «Entrar al catálogo».

## Criterios del Gate

| Criterio | Comando | Resultado esperado | Resultado real | Veredicto |
|---|---|---|---|---|
| `/` muestra las tiendas con pedidos públicos activos y solo esas; un clic lleva a `/pedir/<slug>` sin pedir cuenta | `pnpm exec playwright test e2e/stores-landing.spec.ts` (en `apps/web`) | Ocho tiendas sembradas salen, la apagada no, el clic abre la tienda sin pedir correo | **11 de 11 pasan** (la nueva comprueba que los trazos se ven sin el ratón y que ya no hay bloque de mayorista abajo). Salen las ocho (con «2 productos» y «Sin productos todavía» donde corresponde), «Tienda Apagada» no; el clic abre `/pedir/e2e-portada-1` con sus productos, sin campo de correo, y «← Todas las tiendas» vuelve | OK |
| «Iniciar sesión» arriba a la derecha en la portada y en `/pedir/<slug>`, lleva al login; con sesión, «Mi catálogo» | mismo archivo | Posición (y < 80 px, borde derecho pasado el 70 % del ancho) y destino | Pasan los tres casos: portada, tienda y, con el comprador de la demo, «Mi catálogo» en vez de «Iniciar sesión» | OK |
| Las tarjetas se mueven y respetan «reducir movimiento» | mismo archivo (pruebas 6 y 7) | `translate` negativo al pasar el ratón; ninguno con `reducedMotion` | Pasan; además a mano (`portada-hover.png`) | OK |
| `GET /v1/public/stores` no filtra nada fuera de `slug`, `name`, `product_count` y está limitado por IP | `pnpm exec jest test/public-orders.int.spec.ts test/openapi.int.spec.ts` (en `apps/api`) | Solo esas tres claves; apagada, inactiva o sin cliente genérico no sale | **6 pruebas nuevas de la lista + OpenAPI** pasan: claves exactas, ni razón social ni id de la organización en la respuesta, la tienda apagada o inactiva no aparece, orden por nombre y cada tienda de la lista responde en su catálogo. Límite por IP comprobado en `public-client-ip.int.spec.ts` (cupo propio por visitante, grupo `default`) | OK |
| Sin desbordes a 360 px; Lighthouse accesibilidad ≥ 90 y PWA 100 en `/`; sin errores de consola ni CSP | `node scripts/lighthouse-audit.mjs --path /` y la misma con `--categories accessibility,performance,best-practices` | ≥ 90 y 100 | **`/`: accesibilidad 100, PWA 100, buenas prácticas 100, rendimiento 80 (74–88 según la corrida).** `/pedir/demo` con el botón nuevo: accesibilidad 100, buenas prácticas 100. `scrollWidth = 360` en `/` y en `/pedir/<slug>` (prueba E2E y a mano) | OK |
| Suites completas en verde y el CI del PR | ver abajo | 0 fallos | ver abajo | OK |

## Suites (código final)

| Suite | Resultado |
|---|---|
| E2E completa (`apps/web`) | **176 pasan, 6 saltadas, 0 fallan** (13,6 min); tras los ajustes, portada, tienda pública, móvil, catálogo y PWA: **55 pasan** |
| Web unitarias | 397 pasan (26 suites; las de la portada y `page.spec.tsx`) |
| API | 757 pasan |
| `shared-types` | 212 pasan |
| RLS y rol de API (`pnpm test:db`) | 134 pasan |
| Scripts | 62 pasan |
| `pnpm lint`, `pnpm build`, `pnpm format:check`, `scripts/validate-workflow.sh` | sin errores |

## En la nube de pruebas (2026-12-04)

API y web desplegadas. `scripts/smoke-deployed.mjs` (con dos pasos nuevos: la portada responde con «Iniciar sesión» y `/v1/public/stores` trae solo `name,product_count,slug`): **TODO OK**. E2E de la nube (`e2e-deployed/`, con `stores-landing.spec.ts` nuevo): **18 pasan**; en una corrida el recorrido del comprador nuevo falló por un **502 del panel de Supabase** al ejecutar SQL (falla conocida con la VPN) y pasó 2 de 2 al reintentar. La nube tiene una sola tienda pública («Comercio de Pruebas», 20 productos).

## Nota

La cabecera de la tienda acortó el nombre en teléfono (`max-w-[7rem]`) para que, con «Iniciar sesión» al lado de la ayuda y el carrito, todo quepa en una fila a 360 px.
