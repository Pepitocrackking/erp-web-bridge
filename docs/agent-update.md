# Actualización automática del agente

El agente se actualiza solo, sin que nadie entre al equipo del comercio, y **solo instala lo que firmó el
publicador**. Si la versión nueva no arranca, vuelve sola a la anterior. Viene **desactivada**: se activa
por agente con `update.enabled` en `agent.yaml`.

## Cómo funciona

```
 publicador                       API                          agente (servicio de Windows)
 ──────────                       ───                          ────────────────────────────
 agent-release.mjs publish  ──►  agent_releases  ◄── GET /v1/agent/manifest ──  cada update.check_interval
 (firma Ed25519, SHA-256)        (URL, hash, firma)                              1. ¿versión mayor que la mía y no bloqueada?
                                                                                  2. verifica la FIRMA del manifiesto
 servidor de descargas  ◄───────────────────────────────────────────────────────  3. descarga y comprueba tamaño + SHA-256
 (HTTPS, cualquiera)                                                              4. lo PRUEBA: `erp-agent -selftest`
                                                                                  5. detiene el agente con limpieza (la cola sigue en disco)
                                                                                  6. renombra erp-agent.exe -> .old y pone el nuevo
                                                                                  7. sale con error → el SCM lo reinicia (5 s)
                                                                                  8. la versión nueva cuenta sus arranques; si
                                                                                     llega a update.confirm_after → confirma y borra .old;
                                                                                     si agota update.max_attempts → revierte
```

La API **no ejecuta nada ni decide nada**: solo publica el manifiesto. Aunque alguien controlara la API o el
servidor de descargas, no podría hacer que un agente corra un binario que no firmó el publicador (la clave
pública vive en el `agent.yaml` del agente).

## Garantías

| Qué | Cómo |
|---|---|
| Solo binarios del publicador | Firma Ed25519 sobre `erp-agent-release/v1 \n versión \n plataforma \n sha256 \n tamaño`. Se verifica **antes** de descargar. |
| Integridad de la descarga | El tamaño y el SHA-256 firmados se comprueban mientras se escribe; un cuerpo más largo o distinto se descarta y no deja restos. |
| Nunca se baja de versión | Solo se instala una versión **mayor** (semver, con prereleases). |
| El archivo no cambia entre verificar e instalar | `Apply` recalcula el SHA-256 del archivo preparado justo antes de intercambiarlo. |
| El ejecutable nuevo es un agente válido | `-selftest`: debe arrancar, cargar **la misma configuración** y decir que es **la versión del manifiesto**. Así no se instala un archivo roto ni uno que se identifique con otra versión (bucle infinito). |
| Descarga solo por HTTPS | Se admite `http` únicamente hacia localhost (pruebas), también en cada redirección. |
| No se pierde la cola | La cola `outbox` es SQLite en disco; el agente se detiene con limpieza y la versión nueva la encuentra intacta. Los lotes son idempotentes (`batch_id`). |
| La versión que no arranca revierte sola | El estado vive en `update/state.json`. Cada arranque de la versión nueva sin confirmar suma un intento; al pasar de `max_attempts` se restaura `erp-agent.exe.old`. La versión que falló queda **bloqueada** (no se vuelve a bajar; una mayor sí) y su ejecutable se conserva como `erp-agent.exe.failed`. |
| Un fallo al instalar no entra en bucle | Si el intercambio no se puede hacer (p. ej. sin permisos), se abandona esa versión, se bloquea y se avisa. |
| El panel lo ve | La nota del estado (`Actualizada de X a Y`, `Revertida a X…`, `Actualización X rechazada: …`) viaja en el latido; el panel muestra la versión, avisa de «desactualizado» y alerta de rechazos y reversiones. |

## Puesta en marcha (quien opera la plataforma)

1. **Una sola vez, el par de claves.** La privada firma las versiones; guárdala fuera del repositorio (está en
   `.gitignore` como `.agent-keys/` y `*.key`) y haz copia: quien la tenga puede firmar actualizaciones.

   ```
   node scripts/agent-release.mjs keygen --out <carpeta-segura>
   ```

   Imprime la clave pública (44 caracteres): va en `update.public_key` de cada agente.

2. **Compilar y publicar cada versión.** El número de versión se fija al compilar:

   ```
   cd packages/erp-agent
   set CGO_ENABLED=0
   go build -ldflags "-X github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/version.Version=1.1.0" -o erp-agent-1.1.0.exe ./cmd/erp-agent
   ```

   Sube el `.exe` a un servidor HTTPS (GitHub Releases, S3, un IIS…) y registra la release:

   ```
   node scripts/agent-release.mjs publish --exe erp-agent-1.1.0.exe --version 1.1.0 ^
        --url https://descargas.midominio.com/erp-agent-1.1.0.exe --key <carpeta-segura>\agent-release.key ^
        --notes "Corrige la cola"
   ```

   Usa la base de la API: `--db`, o `DATABASE_URL`, o la de Supabase local. Calcula SHA-256 y tamaño, firma y
   guarda. Los agentes la ven en su próxima comprobación.

3. **Retirar una release defectuosa** (deja de ofrecerse; no toca a quien ya la tiene):

   ```
   node scripts/agent-release.mjs retire --version 1.1.0
   node scripts/agent-release.mjs list
   ```

## Activarlo en un agente

En `agent.yaml` (ver `packages/erp-agent/agent.example.yaml`):

```yaml
update:
  enabled: true
  public_key: "<la clave pública del paso 1>"
```

Y **instala el agente en una carpeta propia** (p. ej. `C:\Program Files\ErpAgent` o `C:\ErpAgent`), porque
el servicio necesita poder **modificar esa carpeta** (renombrar el `.exe`, descargar a `update\`).
`erp-agent service install` se lo concede a la cuenta del servicio cuando `update.enabled` es `true`; por eso no
la pongas en una carpeta compartida con otras cosas. Si activas `update.enabled` en un servicio ya instalado,
hazlo desinstalando y volviendo a instalar (`service uninstall` y `service install`; no borra configuración ni datos) o
dale tú permiso de modificación a esa carpeta a la cuenta del servicio con `icacls`.

`update.dir` (opcional) debe estar **en el mismo disco** que el ejecutable: el intercambio es un renombrado.

## Qué ver en el panel

- Junto a «Agente local»: `v1.0.0 (disponible v2.0.0)` si hay una versión mayor publicada.
- Alerta **«El agente local está desactualizado»**: la versión del agente es menor que la última publicada.
- Alerta **«Problema con la actualización del agente»**: el último intento fue rechazado (hash, firma,
  autoprueba), revertido o no se pudo instalar, con el motivo.
- La nota normal («Actualizada de 1.0.0 a 2.0.0») se muestra bajo el estado, sin alerta.

## Probar

- Pruebas del paquete: `cd packages/erp-agent && go test ./internal/update/` (35 pruebas: firma con un vector
  compartido con Node y TypeScript, descarga y verificación, intercambio y reversión).
- Procesos reales (compila v1, v2 y una v2 que no arranca): `go test ./cmd/erp-agent -run "Actualizacion|Binario|Manifiesto|Ejecutable|Version"`
  (tarda ~2 min; `-short` lo omite).
- **Servicio de Windows de verdad** (Gate 11): `powershell -ExecutionPolicy Bypass -File scripts\test-agent-update.ps1`
  como administrador. Hace 1.0.0 → 2.0.0 con la cola pendiente, rechaza hash y firma erróneos y revierte una
  versión que no arranca. Usa el servicio `ErpAgentUpdTest` y lo borra todo al terminar.

`version.FailOnStart` (`-ldflags "-X …version.FailOnStart=1"`) es un gancho **solo de pruebas** que hace que
una compilación falle al arrancar; un build normal lo deja vacío.

## Límites conocidos

- El instalador de la primera vez no existe: el agente se instala a mano (`erp-agent service install`); solo las
  actualizaciones son automáticas.
- Una sola plataforma probada de extremo a extremo: `windows-amd64` (servicio de Windows). En otros sistemas el
  paquete compila y se prueba con procesos, pero no hay supervisor que reinicie el agente.
- La versión nueva se confirma por **tiempo en marcha** (`confirm_after`), no por haber completado una
  sincronización: sin internet también se confirma si el proceso se mantiene vivo.
- Si el arranque falla antes de ejecutar `main` (un ejecutable que el sistema no puede cargar), no hay quien
  cuente el intento; lo cubre la autoprueba previa al intercambio.
- El agente acepta **una sola** clave pública. Rotar la clave del publicador exige cambiar `public_key` en el
  `agent.yaml` de cada agente a mano (una actualización firmada con la clave nueva no la aceptan los agentes que
  conservan la vieja); no hay soporte de varias claves a la vez.
