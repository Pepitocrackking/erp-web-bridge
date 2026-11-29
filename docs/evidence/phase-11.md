# Evidencia: Fase 11 (Actualización automática del agente)

Rama `phase-11/agent-autoupdate`. Verificado el 2026-11-29 con `pnpm db:reset` (base recreada con todas las migraciones y el seed), `pnpm build` y la pila local completa de Supabase. La prueba del servicio de Windows se corrió **elevada** (UAC aceptado por el usuario) contra un servicio real, `ErpAgentUpdTest`.

## Criterios del Gate 11

| Criterio | Comando | Resultado esperado | Resultado real | Veredicto |
|---|---|---|---|---|
| Actualización real v1 → v2 con el servicio de Windows, sin perder la cola `outbox` | `powershell -ExecutionPolicy Bypass -File scripts\test-agent-update.ps1` (como administrador) | El servicio descarga, verifica, prueba e intercambia el ejecutable; la cola sobrevive y se entrega | Pasa: `service install` crea el servicio con la actualización activada; con la sincronización cortada la 1.0.0 acumula **2 lotes**; el `.exe` pasa a ser la 2.0.0 y el servicio vuelve con un proceso nuevo; cola **antes 2, después 2**; al reanudar, la 2.0.0 entrega los lotes (cola = 0, `sync_logs` 3 → 5); la API registra `agent_version = 2.0.0`; se confirma, el panel recibe «Actualizada de 1.0.0 a 2.0.0» y se borra el respaldo `.old` | ✅ |
| Un binario con hash o firma erróneos se rechaza | mismo script | Se rechaza sin reiniciar el servicio ni dejar restos | Pasa: binario cuyo contenido no coincide con el hash firmado → rechazado; manifiesto firmado con otra clave → rechazado; el ejecutable sigue siendo la 2.0.0, el servicio no se reinició ni cambió de versión y no queda nada en la carpeta de preparación | ✅ |
| Una versión que no arranca revierte sola | mismo script (la 2.0.1 se compila con `version.FailOnStart=1`) | Tras sus arranques fallidos vuelve a la anterior, la bloquea y lo avisa | Pasa: el servicio instala la 2.0.1; tras sus arranques fallidos el SCM la reinicia y se revierte sola a la 2.0.0 con el servicio en marcha; la versión mala queda bloqueada (no se reinstala pasado un tiempo), se conserva como `erp-agent.exe.failed`, el log cuenta fallos y reversión y el latido informa la reversión al panel. Al final `service stop` y `service uninstall` limpian todo | ✅ |

Salida real del script: 28 líneas `OK`, `TODO OK`, `EXIT=0`.

## Verificación completa

| Comprobación | Resultado |
|---|---|
| `bash scripts/validate-workflow.sh` | RESULTADO: OK |
| `pnpm build` | código 0 |
| `pnpm lint` / `pnpm format:check` | código 0 / código 0 |
| `pnpm test` | shared-types **132** (5 suites), web **123** (10 suites), API **302** (18 suites), todo en verde |
| `pnpm test:db` (RLS) | **68** pasaron, 0 fallos (4 nuevas de `agent_releases`) |
| `pnpm test:scripts` | **16** pasaron (5 nuevas de `agent-release.mjs`) |
| `go build`, `go vet`, `gofmt -l` en `packages/erp-agent` | código 0 / código 0 / vacío |
| `go test -race -count=1 ./...` | 17 paquetes `ok` (incluye `internal/update` con 35 pruebas y 5 pruebas de procesos reales en `cmd/erp-agent`, ~105 s) |
| `pnpm e2e` (`apps/web`) | **74 pasaron**, 6 saltadas (las de siempre), 4.9 min; incluye las 4 de `agent-update.spec.ts` |
| E2E del panel `e2e/agent-update.spec.ts` | 4 pasaron |

## Hallazgos corregidos durante el Gate

- **E2E del panel, `release()` no idempotente:** dos pruebas reutilizaban la release 8.0.0 y chocaban con `UNIQUE(version, platform)`. `release()` ahora borra antes de insertar.
- **E2E del panel, aserción demasiado laxa:** `toContainText("v8.1.0")` coincidía con «v8.0.0 (disponible v8.1.0)». Ahora se espera a que desaparezca el aviso y luego se comprueba el texto exacto. El panel releía las releases bien (cada 30 s); el timeout de la prueba era de 30 s y se subió a 150 s.

## Qué se entregó

- **Manifiesto (11.1):** tabla `agent_releases` (versión, plataforma, URL, SHA-256, tamaño, firma Ed25519) con RLS de columnas; `GET /v1/agent/manifest` devuelve la mayor versión activa de la plataforma. `scripts/agent-release.mjs` (`keygen`, `publish`, `retire`, `list`). El mensaje firmado es `erp-agent-release/v1\n<versión>\n<plataforma>\n<sha256>\n<tamaño>\n`; el orden de versiones (semver) está implementado en TypeScript, Go y Node y probado con vectores compartidos.
- **Descarga y verificación (11.2):** `internal/update`. Comprueba la firma **antes** de descargar, descarga solo por HTTPS (http solo a localhost), verifica tamaño y SHA-256 mientras escribe, y corre `erp-agent -selftest` sobre el binario preparado (debe cargar la misma configuración y decir que es la versión del manifiesto).
- **Intercambio y reversión (11.3):** el agente se detiene con limpieza (la cola es SQLite en disco), `exe` → `exe.old`, el nuevo pasa a `exe` y el servicio sale con error para que el SCM lo reinicie. La versión nueva cuenta sus arranques; confirma a los `confirm_after` segundos vivo; si agota `max_attempts` se restaura la anterior y se bloquea la mala. `service install` concede a la cuenta del servicio permiso de modificación sobre la carpeta del ejecutable.
- **Panel (11.4):** versión del agente junto al estado, aviso «(disponible vX)», alerta «El agente local está desactualizado» y alerta «Problema con la actualización del agente» (rechazo, reversión o fallo al instalar) con el motivo; el latido lleva `update_note`.
- **Documentación:** `docs/agent-update.md` (cómo funciona, garantías, puesta en marcha, límites conocidos).
- **Decisiones (aplicadas sin preguntar por la autorización del usuario del 2026-11-29):** desactivada por defecto (`update.enabled`), releases globales (no por organización), una sola clave pública, confirmación por tiempo en marcha, el panel mira solo `windows-amd64`.
