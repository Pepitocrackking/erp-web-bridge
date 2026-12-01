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

## 17.9: recorrido contra la nube

Web desplegada el 2026-11-30 en https://erp-web-bridge-web.vercel.app (la API no cambió en la
Fase 17). Organización de pruebas `pruebas`.

### Lo automático (hecho)

- `node scripts/run-with-secrets.mjs -- node scripts/smoke-deployed.mjs`: **TODO OK** (16 pasos).
- `apps/web/e2e-deployed/` en un Pixel 7 emulado: 14 pruebas en verde, entre ellas
  - **`journey.spec.ts`: un comprador NUEVO** crea su cuenta, ve el aviso de que aún no tiene acceso, pide
    acceso (un error del servidor no le borra lo escrito), el administrador lo aprueba desde el panel,
    el comprador ve el catálogo, cambia la cantidad y ve el precio al instante, agrega (aviso
    emergente), confirma el pedido y lo encuentra en «Mis pedidos» con el mismo total y el estado
    «Recibido». Limpia después al usuario, su solicitud, su pertenencia y el pedido (se comprobó que no
    queda nada).
  - `phase17.spec.ts`: credenciales incorrectas (mismo mensaje para un correo inexistente, foco en la
    contraseña), precio en vivo, «Mis pedidos», cierre por inactividad con reloj simulado (aviso a los 4:30
    y cierre a los 5:00), cierre en el servidor con la cookie de actividad vencida, y «Vaciar carrito»
    con el diálogo de la app.
  - `no-secrets-in-bundle.spec.ts`: ningún secreto llega al navegador.
- Las mismas pruebas de la Fase 17 en escritorio (`--project=escritorio`): 6 de 6.
- Lighthouse 11 sobre la web desplegada: `/login` y `/registro` con accesibilidad 100 y PWA 100.

### Hallazgos de la revisión visual (capturas de la nube)

| Hallazgo | Gravedad | Estado |
| --- | --- | --- |
| El aviso «Pedido recibido» (arriba al centro) tapaba los botones de la cabecera de «Mis pedidos» unos segundos | No cosmético (estorbaba para navegar) | Corregido: los avisos salen abajo al centro |
| El carrito muestra «Calculando precios…» con la tabla vacía hasta que llega la cotización | Cosmético | Sin cambios (ya existía; dura una fracción de segundo) |

### Recorrido en un teléfono REAL (2026-11-30, hecho por el usuario)

El criterio del Gate 17 pide que un comprador nuevo lo complete «sin ayuda, en un teléfono». La
prueba de arriba lo hace en un teléfono emulado; el usuario lo repitió en su teléfono Android real
(Chrome) contra `https://erp-web-bridge-web.vercel.app`: registro, solicitud de acceso, aprobación
del administrador, precio en vivo, aviso al agregar, pedido confirmado, «Mis pedidos», contraseña
equivocada e inactividad de 5 minutos. **Resultado: todo bien.** Pedido de la prueba: 9,00 USD.
Los datos de la prueba (usuario, solicitud, pertenencia y pedido) se borraron de la nube.

| Hallazgo del usuario | Gravedad | Estado |
| --- | --- | --- |
| La fila «cantidad + Agregar» de cada producto se veía pegada al bloque de precio | Cosmético | Corregido: más espacio y una línea separadora (`add-to-cart.tsx`), redesplegado |
| Al entrar con `/registro?empresa=pruebas`, el código de la empresa llega vacío a «Acceso al catálogo» (la guía decía que venía escrito) | Cosmético | Sin cambios; anotado en el backlog |
| El RIF `J-30000001-1` de la guía no corresponde a ningún cliente de la organización de pruebas; el administrador tuvo que elegir el cliente a mano (flujo que ya existe) | Error de la guía | Guía corregida abajo |

Guía usada (10 minutos). Paso 2 corregido: el administrador elige el cliente `C-001 · BODEGA DE
PRUEBAS C.A.` (con crédito) en la lista «Cliente del ERP» al aprobar, porque el RIF escrito no
coincide con ninguno.

1. En el teléfono abre `https://erp-web-bridge-web.vercel.app/registro?empresa=pruebas` y crea una
   cuenta con **un correo cualquiera** (en la nube de pruebas se confirma solo) y una contraseña de 8 o más
   caracteres.
2. En «Acceso al catálogo» escribe el código de la empresa `pruebas` y cualquier RIF (por ejemplo
   `J-30000001-1`) y pulsa «Solicitar acceso». Debe decir «Pendiente de aprobación».
3. En el ordenador (o en otra pestaña) entra como administrador a `/admin/solicitudes` y pulsa
   «Aprobar» en esa solicitud.
4. En el teléfono recarga: debe abrirse el catálogo. Cambia la cantidad de un producto y mira que el
   precio y el total cambian ahí mismo. Agrega uno, ve al carrito, escribe una nota que empiece con
   «PRUEBA TELÉFONO» y confirma. Debe salir «Pedido recibido».
5. Pulsa «Ver mis pedidos»: el pedido debe estar arriba, con su total en USD y Bs y el estado
   «Recibido».
6. Aparte: escribe una contraseña equivocada en `/login` (debe salir «Correo o contraseña incorrectos.»
   y el cursor volver a la contraseña) y deja el teléfono quieto 5 minutos con la web abierta (a los
   4:30 debe aparecer «¿Sigues ahí?» y al llegar a 5:00 volver al login con el aviso).
7. Anota cualquier cosa rara (aunque sea pequeña) y el correo que usaste: yo borro después ese
   usuario y su pedido de prueba.

## Gate 17 (verificación final, 2026-11-30)

Partiendo de una base local recreada (`pnpm db:reset`) y con la web ya desplegada con el último commit.

| Comprobación | Comando | Resultado |
| --- | --- | --- |
| Flujo de trabajo | `bash scripts/validate-workflow.sh` | RESULTADO: OK |
| Build, lint, formato | `pnpm build`, `pnpm lint`, `pnpm format:check` | 3 de 3 con código 0 |
| Pruebas unitarias | `pnpm test` | shared-types 162, API 371, web 280 (20 suites): todas pasan |
| RLS y scripts | `pnpm test:db`, `pnpm test:scripts` | 94 y 33 pruebas, 0 fallos |
| Agente Go | `go test -race -count=1 ./...` | 19 paquetes OK |
| E2E local completo | `pnpm e2e` (apps/web) | 119 pasan, 6 saltadas (capturas del README), código 0 |
| Nube: humo | `node scripts/run-with-secrets.mjs -- node scripts/smoke-deployed.mjs` | TODO OK |
| Nube: navegador real | `playwright.deployed.config.ts` (teléfono y escritorio) | 16 de 16 |
| Lighthouse 11 móvil | `node scripts/lighthouse-audit.mjs` | 9 pantallas: accesibilidad 100 y PWA 100 |

| Criterio del Gate | Evidencia | Veredicto |
| --- | --- | --- |
| Un comprador nuevo completa solicitud, aprobación, pedido e historial sin ayuda, en un teléfono | `e2e-deployed/journey.spec.ts` (Pixel 7 emulado y escritorio, 2 de 2) y recorrido del usuario en su teléfono Android real: todo bien | Pasa |
| El precio y el total cambian en la tarjeta con el tramo correcto y coinciden con la API | `e2e/pricing.spec.ts` «la tarjeta cotiza en vivo… y coincide con lo que cobra la API» (1, 9, 10, 49 y 50 uds); `test/live-price.spec.tsx` | Pasa |
| Clave o usuario incorrectos: alerta con estilo, sin revelar cuentas; 5 min sin actividad cierran la sesión con alerta, con navegador real contra la web desplegada | `e2e-deployed/phase17.spec.ts` (credenciales, inactividad 4:30/5:00 y cookie vencida; teléfono y escritorio) y `e2e/idle.spec.ts` (12) | Pasa |
| Ningún `alert()`/`confirm()` ni mensaje de error sin estilo en las pantallas principales | `test/no-native-dialogs.spec.tsx` (3 pruebas) y `test/alerts.spec.tsx`; la nube comprueba que «Vaciar carrito» usa un diálogo propio | Pasa |
| Lighthouse: accesibilidad ≥ 90 y PWA 100 % | `scripts/lighthouse-audit.mjs`: 100 y 100 en las 9 pantallas | Pasa |
