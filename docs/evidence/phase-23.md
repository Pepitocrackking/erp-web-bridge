# Evidencia de la Fase 23: instalador del agente para el primer despliegue

Verificado el 2026-12-03 en la rama `phase-23/agent-installer`, partiendo de `pnpm db:reset` (migraciones desde los archivos sobre una base nueva) y `bash scripts/saint-sandbox.sh reset` (sandbox en su seed). No depende de Meta ni de un Saint real: todo se probó contra el sandbox de Saint en Docker con el **paquete real**, compilado, descomprimido con `Expand-Archive` de Windows e instalado con `install.ps1` en una consola de administrador (UAC aceptado).

## Criterios del Gate

Todos salen de `scripts\test-agent-installer.ps1` (administrador), corrida final sobre la base recién recreada: **«TODO OK», 36 comprobaciones OK y 0 FALLO**, sin restos (ni servicio, ni carpetas, ni login SQL temporal, ni borradores en el sandbox, ni la organización de prueba).

| Criterio | Cómo se comprobó | Resultado | Veredicto |
|---|---|---|---|
| Desde el zip y con un solo comando, un equipo limpio queda con el agente como servicio, configuración cifrada, conectado a la API y con el catálogo sincronizado | `install.ps1 -Yes -ApiUrl … -Erp saint -Server … -Orders` desde el paquete descomprimido | Código 0 y «Conectado, versión 0.0.9». Servicio `ErpAgentInstTest` en marcha como `NT AUTHORITY\LocalService`, arranque automático, ejecutable copiado a `Program Files` (solo administradores escriben ahí). `agent.yaml` con `api_key` y `dsn` en `dpapi:` y ninguna en claro, no legible por usuarios corrientes. La nube vio el latido, **311 productos y 48 clientes** | OK |
| Un pedido web baja como borrador al sandbox de Saint con las tablas fiscales intactas | Pedido `pending_sync` insertado en la nube; el agente instalado lo toma | `synced_to_erp`; en Saint **un** borrador `B` del cliente `C00001`; huella (filas + `CHECKSUM_AGG`) de `SAFACT`, `SAITEMFAC`, `SAACXC`, `SACLIE`, `SAPROD` y `SAEXIS` idéntica antes y después (la comprobación exige una huella válida: no puede pasar en vacío) | OK |
| Con una clave mala, un ERP caído o un login con permisos de más, el asistente se detiene antes de instalar, explica y no deja nada | Tres corridas con `install.ps1`; el login es un login SQL temporal en `db_datawriter` creado y borrado como `sa` | Cada una termina con código 1, «NO se instaló nada», el motivo («rechazó la clave del agente», error del ERP, «puede escribir fuera de los borradores») y `NothingInstalled` (sin servicio, sin `ProgramData`, sin `Program Files`). También: contraseña mala (el error del controlador no la repite), faltan clave y contraseña (código 2), ejecutable manipulado (código 2, «paquete dañado») y `-CheckOnly` (311 y 48, sin escribir) | OK |
| Ningún secreto aparece en la salida del asistente, en el registro ni en la línea de comandos del servicio | La prueba busca la clave y la contraseña (y la del login temporal) en la salida de cada corrida, en el registro del agente, en `agent.yaml` y en `Win32_Service.PathName` | Cero coincidencias en todos. Además, en Go: apagar el redactor rompe 3 pruebas (mutación comprobada) y los errores del controlador que repiten la DSN salen como `***` | OK |
| Desinstalar deja el equipo sin servicio y sin los archivos que creó el asistente (los datos y la configuración solo con la opción explícita) | `install.ps1 -Uninstall` y luego `-Uninstall -RemoveData` | La primera quita el servicio y el ejecutable y **conserva** `agent.yaml` y `data\agent.db`; la segunda deja el equipo sin nada. Una prueba de Go confirma que `-remove-data` no borra una carpeta sin `agent.yaml` | OK |

Además: reinstalar sobre una instalación existente (`-Force`) funciona, deja el servicio en marcha, conserva la base local y no duplica pedidos.

## Verificación completa

| Comando | Resultado |
|---|---|
| `pnpm db:reset` y `bash scripts/saint-sandbox.sh reset` | migraciones desde los archivos; sandbox en su seed |
| `bash scripts/validate-workflow.sh` | OK |
| `pnpm install --frozen-lockfile`, `pnpm format:check`, `pnpm lint`, `pnpm build`, `pnpm audit` | sin cambios, sin avisos, sin errores, 3 tareas, sin vulnerabilidades |
| `pnpm test` | shared-types 212, web 348, API **750** (46 suites), todo pasa |
| `pnpm test:db` | 134 de 134 |
| `pnpm test:scripts` | **62** de 62 (12 nuevas del paquete) |
| `go vet`, `gofmt -l`, `go test -race ./...` (con el sandbox) | 21 paquetes ok, incluidos `internal/setup` y `cmd/erp-agent` (≈50 pruebas nuevas, 2 contra el sandbox real) |
| `pnpm exec playwright test` (en `apps/web`, tras `pnpm db:reset`) | **161 pasan, 6 saltadas, 0 fallan** (salida 0, 11,8 min) |
| `scripts\test-agent-installer.ps1` (administrador) | **TODO OK** (36 OK, 0 FALLO) |

## Qué se encontró y se corrigió durante la fase

- **No se podía confirmar «conectado» con la API de entonces** (el latido solo responde `ok`). Se añadió `GET /v1/agent/status` (clave del agente; versión, último latido y última sincronización de SU organización, con la hora del servidor). El instalador compara con la hora del servidor tomada **antes** de arrancar, así un latido viejo no cuenta, y con una API anterior sin la ruta avisa en vez de fallar. Requiere redespliegue de la API.
- **El ejecutable no debe vivir en `ProgramData`** (cualquier usuario podría reemplazar un binario que corre como servicio): el instalador lo copia a `C:\Program Files\ErpAgent`; la prueba comprueba que solo administradores escriben ahí.
- **`install.ps1` necesita BOM UTF-8**: Windows PowerShell 5.1 lee un `.ps1` sin BOM como ANSI y rompe los acentos. Una prueba lo vigila.
- **Trampas de Windows PowerShell 5.1 en los scripts de prueba:** no escapa las comillas dobles de un argumento a `docker`/`bash -c` (hay que escribir `\"`); la salida de un `.ps1` redirigida a un archivo pierde los acentos; `System.Web` se carga con `Add-Type`. Una primera versión de la comprobación «tablas intactas» pasaba **en vacío** por un nombre de base vacío: ahora la huella debe ser válida o la prueba se detiene.
- **Intermitencia de `notifications.int.spec` (preexistente, agravada por mis pruebas de la Fase 22):** `NotificationsService.run()` mira TODAS las organizaciones y varios archivos de prueba corren a la vez sobre la misma base; las pruebas nuevas de `staff-orders` activan avisos y a veces la pasada global veía eventos ajenos (`events: 2`). `run` acepta ahora `{ orgId }` (sin argumento hace lo de siempre, lo que usa el planificador) y la prueba de avisos lo usa. 6 corridas seguidas de los archivos que interferían: 6 de 6.
- **Carrera de hidratación en `pricing.spec.ts`** (la misma que la Fase 21 corrigió en `cart.spec.ts`): el clic en «Agregar» llegaba justo al hidratar y agregaba 1 en vez de 9. Se añade la misma espera; las pruebas de `/pedir` esperan a que la página termine de cargar. Nota para el futuro: `--repeat-each` **no sirve** con archivos `describe.serial` (repite cada prueba, no el archivo) y deja la base con estado cambiado; para repetir hay que invocar el archivo entero varias veces.
- La primera corrida elevada dejó un borrador huérfano en `SAPEDIDO` porque la limpieza del script usaba el `Sql` roto: borrado a mano y corregido.

## Pendiente de despliegue (no es código)

Redesplegar la API en Vercel (ruta nueva `GET /v1/agent/status` y el filtro opcional de `NotificationsService.run`; ninguna migración nueva). Sin el redespliegue el instalador funciona igual contra la nube, pero no puede confirmar el latido.

## Sin credenciales en el repositorio

Revisión del diff `main...HEAD` y escaneo con gitleaks (imagen local, mismo rango que el CI). Los secretos de las pruebas se generan al azar (`[guid]`/`randomBytes`); la contraseña del login `erp_agent` del sandbox llega por `SAINT_AGENT_TEST_DSN`, no está escrita en los scripts.
