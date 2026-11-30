# Evidencia de la Fase 17: pulido de la web

Se completa a medida que se cierran las tareas. Lo medido contra la nube (17.9) y el Gate 17 se
añaden al final.

## 17.8: accesibilidad, móvil y PWA

Medido el 2026-11-30 con **Lighthouse 11** (móvil, emulación por defecto) sobre la compilación de
producción local (`next start`) con el seed de demo, entrando con Playwright como comprador
(`cliente@demo-saint.test`) y como administrador (`admin@demo-saint.test`) y pasando la cookie de sesión
a Lighthouse. Se usa Lighthouse 11 porque desde la 12 desaparece la categoría PWA.

| Pantalla | Ruta | Accesibilidad | PWA |
| --- | --- | --- | --- |
| Entrar | `/login` | 100 | 100 |
| Crear cuenta | `/registro` | 100 | 100 |
| Catálogo (comprador) | `/catalogo` | 100 | 100 |
| Carrito | `/carrito` | 100 | 100 |
| Mis pedidos | `/pedidos` | 100 | 100 |
| Panel | `/admin` | 100 | 100 |
| Solicitudes de acceso | `/admin/solicitudes` | 100 | 100 |
| Precios y listas | `/admin/precios` | 100 | 100 |
| Avisos por WhatsApp (panel) | `/admin/notificaciones` | 100 | 100 |

Criterio del Gate 17 («accesibilidad ≥ 90 y PWA 100 % en las pantallas principales»): **cumplido en las 9**.

Reproducir: con la web en `:3100`, la API en `:3001` y `pnpm db:reset`,
`node scripts/lighthouse-audit.mjs [--out informe.json]` (sale con código 1 si alguna pantalla no cumple).
El script vuelve a entrar antes de cada pantalla porque la sesión se cierra a los 5 minutos de
inactividad (17.6).

### Hallazgos de la primera medición y su arreglo

La primera pasada dio 94 en el catálogo con dos fallos, ya corregidos (ahora 100):

- `color-contrast`: el marcador «Sin imagen» (`text-slate-400` sobre `bg-slate-100`) y los textos
  «← Anterior» / «Siguiente →» deshabilitados de la paginación. Pasan a `text-slate-600` y `text-slate-500`.
- `heading-order`: el nombre del producto era un `<h3>` bajo el `<h1>`. Pasa a `<h2>`.

### Teclado y pantalla de teléfono (`apps/web/e2e/a11y-mobile.spec.ts`, 8 pruebas)

- Se entra sin ratón: Tab recorre correo, contraseña y «Entrar», y Enter envía.
- El foco se ve: un botón enfocado con teclado tiene contorno.
- Agregar al carrito solo con teclado (cantidad, Tab, Enter) muestra el aviso.
- El diálogo de «Vaciar carrito» deja la página de fondo inerte, Esc lo cierra y el foco vuelve al botón.
- A 360 px de ancho: catálogo, carrito, pedidos, panel, entrar y crear cuenta **no** se desplazan de
  lado, «Salir» siempre cabe en la pantalla (el menú del panel envuelve, hallazgo de la Fase 16) y los
  botones principales miden al menos 28 px de alto.

### Otras comprobaciones de la fase

- Web: 280 pruebas de jest (20 suites); `pnpm lint` y `pnpm format:check` limpios.
- E2E de Playwright de la web: más de 200 pruebas en verde repartidas en tandas (acceso, admin, carrito,
  catálogo, demo, precios, PWA, seguridad, simulador, WhatsApp, tasa automática, inactividad,
  pedidos, accesibilidad/móvil). No incluye `orders-to-erp`, `orders-to-odoo` ni
  `orders-to-chrystal`, que necesitan los sandboxes de Docker y no se tocaron.
- Un fallo intermitente observado una vez en `cart.spec.ts` («un pedido que supera el límite de crédito»)
  pasó 15 de 15 en repetición; es la carrera ya conocida de esa suite.
