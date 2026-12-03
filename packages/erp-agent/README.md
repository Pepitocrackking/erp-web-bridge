# erp-agent

Agente local en Go (un único `.exe`, sin CGO ni dependencias externas). Fuera del workspace pnpm.

Lee el ERP del comercio (Saint, Odoo y Chrystal) y empuja **solo los cambios** por HTTPS a la API. Nunca abre puertos: todas las conexiones son salientes.

## Cómo funciona

```
ERP (Saint / Odoo / Chrystal / mock) ──► Syncer ──► cola SQLite (outbox) ──► Sender ──HTTPS──► API
                         │                                    │
                         └── huellas SHA-256 (delta) ◄────────┘ (se guardan al confirmar)
```

- **Delta sync:** el hash de cada producto es SHA-256 de `sku \x1f precio \x1f stock \x1f nombre` (importes con 2 decimales; forma canónica documentada en `internal/delta`). Solo se envía lo que cambió respecto a las huellas guardadas.
- **Reconciliación completa** periódica (`sync.reconcile_interval`): envía todo el inventario en lotes de 1000; el último desactiva en la nube lo que ya no existe en el ERP. Si el ERP devuelve 0 registros habiendo enviado antes, **no** reconcilia (protege el catálogo).
- **Tolerancia a cortes de red y de luz:** cada lote se guarda en SQLite con su `batch_id` antes de enviarse y solo sale de la cola cuando la API responde 200. Un reenvío tras un corte usa el mismo `batch_id` y la API lo reconoce como duplicado. Reintentos con backoff exponencial (1 s → 5 min, con jitter) y respeto de `Retry-After` (429).
- **Pedidos hacia el ERP (Fase 7):** en cada ciclo el agente pide a la API los pedidos `pending_sync` (`GET /v1/orders/pending`, los más antiguos primero) y los deja en el ERP como **borradores**, de uno en uno. Solo escribe en las dos tablas de `order_draft` del mapeo; es idempotente por el id del pedido web. Después avisa a la API: `POST /v1/orders/:id/confirm` con la referencia del borrador (el pedido pasa a `synced_to_erp`) o, si el ERP lo rechaza de forma permanente (cliente o SKU inexistente o inactivo), `POST /v1/orders/:id/fail` con el motivo (pasa a `error`; el personal puede reintentarlo desde el panel). Los fallos transitorios (red, ERP o API caídos) no se informan: el pedido sigue pendiente y se reintenta en el próximo ciclo sin duplicar el borrador. Se desactiva con `orders.enabled: false`.

## Uso

```
cp agent.example.yaml agent.yaml   # y editar
go run ./cmd/erp-agent -config agent.yaml            # corre hasta Ctrl+C
go run ./cmd/erp-agent -config agent.yaml -once      # un ciclo, vacía la cola y sale
go run ./cmd/erp-agent -config agent.yaml -reconcile # fuerza una reconciliación completa al arrancar
go run ./cmd/erp-agent -version
```

Compilar el `.exe`: `CGO_ENABLED=0 go build -o erp-agent.exe ./cmd/erp-agent`.

Los logs salen por stderr, en JSON por defecto (`log.format: text` para leerlos a ojo). Con `log.file` van además a un archivo que rota por tamaño (`log.max_size_mb`, `log.max_backups`). El heartbeat informa a la API la versión, la profundidad de la cola y el último error.

## Instalación guiada (primer despliegue en un comercio)

```
erp-agent setup                       # asistente: pregunta lo que falta, comprueba, instala el servicio y espera la conexión
erp-agent setup -check-only ...       # solo comprueba (API, ERP, login restringido); no escribe nada
erp-agent setup -uninstall            # quita el servicio y el ejecutable; conserva la configuración y los datos
```

Lo normal es usar el paquete `.zip` con `install.ps1` (`scripts/build-agent-package.mjs`); la guía para quien instala está en
[docs/agent-install.md](../../docs/agent-install.md). El asistente comprueba **antes de escribir nada**: que la API acepte la
clave, que el ERP responda y que el login sea el restringido (con `sa` o con permisos de más se niega). Si algo falla, no instala
nada; si falla después de instalar, deshace lo que creó y guarda un registro sin secretos. La clave y la contraseña **no tienen
opción de línea de comandos**: van por `ERP_AGENT_API_KEY` y `ERP_AGENT_DB_PASSWORD` o se piden sin eco. Los pedidos hacia el ERP
quedan apagados salvo `-orders`.

## Como servicio de Windows

El mismo `erp-agent.exe` se instala como servicio: arranca con Windows (arranque automático retrasado), se reinicia solo si falla y no necesita una sesión abierta.

```
erp-agent service install -config C:\ProgramData\ErpAgent\agent.yaml -encrypt-secrets   # consola de administrador
erp-agent service start
erp-agent service status
erp-agent service stop
erp-agent service uninstall      # no borra la configuración, la base ni los logs
```

Diseño y garantías (probadas con `scripts/test-windows-service.ps1`):

- **Cuenta sin privilegios:** corre como `LocalService` (o `NetworkService`, o una cuenta dedicada con `-account DOMINIO\usuario -password-env VAR`). `LocalSystem` se rechaza a propósito.
- **Secretos fuera de la línea de comandos:** el servicio se lanza solo con `-config <ruta> -service-name <nombre>`. La `api_key` y la DSN viven en `agent.yaml`; al instalar, el archivo queda con permisos restringidos (SYSTEM y administradores: control total; la cuenta del servicio: lectura; nadie más).
- **Recuperación:** si el proceso muere o termina con error, el Service Control Manager lo reinicia a los 5 s, luego a los 15 s y luego cada 60 s; el contador se reinicia tras un día sin caídas. Una parada normal (`stop`, apagado de Windows) cancela el ciclo, espera a que termine lo que está enviando (hasta 30 s) y sale limpio.
- **Arranque honesto:** el servicio solo se declara «en marcha» cuando el agente ya está armado (configuración válida, ERP y base local abiertos). Una configuración mala hace fallar `service start` con el motivo, no deja un servicio «corriendo» que no hace nada.
- **Logs:** sin stderr, escribe en `log.file`; si falta, en `erp-agent.log` junto a la base local. Los hitos y fallos van además al Visor de eventos de Windows (origen `ErpAgent`).
- **Carpetas:** al instalar se crean la carpeta de la base local y la del log (si es otra) y la cuenta recibe permiso de modificación solo sobre ellas. Recomendado: `C:\ProgramData\ErpAgent\agent.yaml` con `store.path: data/agent.db`.
- **Conexión al ERP:** usa el login restringido `erp_agent` de siempre; el servicio no cambia nada de la seguridad contable.

**`-encrypt-secrets`** cifra con DPAPI (ver la sección siguiente) los secretos de `agent.yaml` **antes** de crear el servicio, así que nunca hay un servicio instalado con las credenciales en texto plano ni depende de que alguien recuerde `config encrypt` en el comercio. Es idempotente (reinstalar con el archivo ya cifrado no cambia nada) y, si el archivo cifrado no cargara de vuelta, no se instala nada. Sin esa opción la instalación funciona igual, pero **avisa** de qué secretos quedaron en texto plano (nunca muestra su valor) y cómo cifrarlos. La actualización automática del agente no necesita volver a cifrar: el archivo sigue en el mismo equipo.

`service install` valida el `agent.yaml` **antes** de tocar el sistema y lista todos los problemas juntos. Con `-name` se pueden instalar varios agentes (por ejemplo, uno por empresa) en la misma máquina. En Linux y macOS el subcomando existe pero responde que solo funciona en Windows.

## Cifrar los secretos de agent.yaml (Windows)

```
erp-agent config status  -config agent.yaml   # qué valores están cifrados y cuáles en texto (nunca muestra uno)
erp-agent config encrypt -config agent.yaml   # cifra x-api-key y las DSN / contraseñas con DPAPI
erp-agent config decrypt -config agent.yaml   # los vuelve a dejar en texto (p. ej. para cambiar de equipo)
```

Los valores quedan como `dpapi:<base64>` y el agente (y el servicio) los descifran solos al arrancar. Se usa DPAPI en
**ámbito de máquina**: solo ese equipo los descifra, así que copiar `agent.yaml` a un respaldo o a otro PC no filtra las
credenciales. El resto del archivo (comentarios, orden) queda igual y se conservan sus permisos. Si el resultado no cargara,
no se escribe nada. Las variables `ERP_AGENT_*` siguen teniendo prioridad (sirven para mover el archivo sin descifrarlo).
Límite: protege el archivo robado o copiado, no a alguien con acceso local capaz de ejecutar código en el equipo.

## Desarrollo

```
go build ./... && go test ./... && go vet ./... && gofmt -l .
```

Prueba contra el sandbox real de Saint (se omiten si no hay variables). `SAINT_TEST_DSN` es el administrador, que solo usan las pruebas para preparar datos y tomar huellas; `SAINT_AGENT_TEST_DSN` es el login restringido del agente (`erp_agent`) y activa las pruebas de la garantía de cero riesgo contable:

```
SAINT_TEST_DSN='sqlserver://sa:<MSSQL_SA_PASSWORD codificada>@localhost:14330?database=SAINT_DEMO&encrypt=disable' \
SAINT_AGENT_TEST_DSN='sqlserver://erp_agent:Agent_Demo_2026%21@localhost:14330?database=SAINT_DEMO&encrypt=disable' \
  go test -count=1 -v ./internal/erp/saint/
```

Prueba contra el sandbox de Odoo (`bash scripts/odoo-sandbox.sh up`; se omite sin la variable):

```
ODOO_TEST_URL=http://localhost:18069 go test -count=1 -v ./internal/erp/odoo/
```

Configuración y seguridad del adaptador de Odoo: [`docs/odoo.md`](../../docs/odoo.md).

Prueba contra el sandbox supuesto de Chrystal (`bash scripts/chrystal-sandbox.sh up`; se omite sin las variables):

```
CHRYSTAL_TEST_DSN='postgres://chrystal:chrystal_demo_2026@localhost:15432/chrystal_demo' \
CHRYSTAL_AGENT_TEST_DSN='postgres://erp_agent:agent_demo_2026@localhost:15432/chrystal_demo' \
  go test -count=1 -v ./internal/erp/chrystal/
```

⚠ El adaptador de Chrystal **no está validado** contra un Chrystal real: [`docs/chrystal.md`](../../docs/chrystal.md).

## Validar el mapeo y probar en seco (antes de un piloto)

```
erp-agent validate -config agent.yaml -out informe.md -suggest variante.yaml   # compara el mapeo con la base real (solo lee)
erp-agent dry-run  -config agent.yaml                                          # lee y arma los lotes sin enviar ni escribir nada
```

`validate` revisa tablas, columnas, tipos, datos, el índice único del id web, la secuencia y los permisos del login, y propone correcciones como una
**variante** del mapeo (`extends:`). **La validación contra un Saint real sigue pendiente de un cliente piloto**: ver [`docs/saint-validation.md`](../../docs/saint-validation.md)
y la guía [`docs/saint-pilot.md`](../../docs/saint-pilot.md). Para probar la herramienta con el sandbox alterado: `bash scripts/saint-sandbox.sh alt`.

## Seguridad contable de los pedidos

El agente **solo escribe borradores** y lo garantiza en tres capas (detalle en `docs/saint-sandbox.md`): una lista blanca en el código (solo `SELECT` e `INSERT` en las dos tablas del borrador), un login SQL dedicado sin permisos sobre lo fiscal y pruebas automáticas que comparan la huella de las tablas fiscales. **Conecta siempre con un login restringido, nunca con `sa`:** al arrancar el agente le pregunta a SQL Server qué puede escribir su login y, si puede escribir fuera de los borradores, se niega a procesar pedidos (el motivo llega al heartbeat y al panel) hasta que se corrija. La sincronización de productos y clientes sigue funcionando.

## Estructura

| Paquete | Responsabilidad |
|---|---|
| `cmd/erp-agent` | punto de entrada y flags |
| `internal/erp`, `erp/mock`, `erp/saint` | modelo canónico, interfaz `Adapter` y sus implementaciones |
| `internal/delta` | hash, huellas y diff |
| `internal/batch` | construcción de lotes (delta y reconciliación) con la forma exacta del contrato |
| `internal/sync` | ciclo de sincronización (decide delta o reconciliación) |
| `internal/store` | SQLite: huellas, metadatos y cola (`outbox`) |
| `internal/api` | cliente HTTPS y clasificación de errores |
| `internal/sender` | vacía la cola con reintentos y backoff |
| `internal/config` | carga y validación del YAML |
| `internal/agent` | une todo: bucle de sync, sender y heartbeat |
