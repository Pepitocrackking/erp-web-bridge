<#
.SYNOPSIS
  Gate 11, prueba real de la actualización automática del agente como SERVICIO DE WINDOWS:
  1.0.0 -> 2.0.0 sin perder la cola outbox, rechazo de binarios con hash o firma erróneos y
  reversión automática de una versión que no arranca.

.DESCRIPTION
  Necesita PowerShell como administrador, Supabase local con el seed (organización demo-mock),
  Go y Node. Levanta la API (si no está en el puerto 3001) y un proxy de pruebas
  (scripts/update-test-proxy.mjs) que sirve las descargas y puede cortar la sincronización.
  Usa un servicio propio (ErpAgentUpdTest) y la carpeta C:\ProgramData\ErpAgentUpdateTest; al
  terminar lo borra todo (servicio, carpeta, releases de prueba y la nota del panel).

  Salida: una línea por comprobación (OK / FALLO) y código de salida 0 solo si todas pasan.
  Tarda unos 6 a 8 minutos (la reversión espera las acciones de recuperación del servicio: 5 s,
  15 s y 60 s).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\test-agent-update.ps1
#>
param(
  [string]$ApiUrl = "http://localhost:3001",
  [string]$ApiKey = "erp_dev_demo_mock_key",
  [string]$OrgSlug = "demo-mock",
  [string]$ServiceName = "ErpAgentUpdTest",
  [string]$DbContainer = "supabase_db_erp-web-bridge",
  [int]$ProxyPort = 3998
)
$ErrorActionPreference = "Continue"
$repo = Split-Path -Parent $PSScriptRoot
$failures = 0
function Check($ok, $msg, $detail = "") {
  if ($ok) { Write-Host "OK     $msg" } else { Write-Host "FALLO  $msg  $detail"; $script:failures++ }
}
function Wait-Until([scriptblock]$cond, [int]$seconds, [int]$every = 2) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) { if (& $cond) { return $true }; Start-Sleep -Seconds $every }
  return $false
}
function ServiceExists { $null -ne (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) }
function SvcInfo { Get-CimInstance Win32_Service -Filter "Name='$ServiceName'" }
function Psql($sql) { "$(docker exec $DbContainer psql -U postgres -t -A -c $sql)".Trim() }
function Proxy($path) { try { Invoke-RestMethod -Uri "http://127.0.0.1:$ProxyPort$path" -TimeoutSec 5 } catch { $null } }
function Beats { $b = Proxy "/__heartbeats"; if ($null -eq $b) { @() } else { @($b) } }
function LastBeat($version) { Beats | Where-Object { $_.agent_version -eq $version } | Select-Object -Last 1 }
function DiskVersion { ("$(& $agent -version 2>&1)").Trim() }
function Note { "$(Psql "select coalesce(agent_update_note,'') from organizations where slug='$OrgSlug'")" }

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Write-Host "Esta prueba necesita PowerShell como administrador."; exit 2 }
if (ServiceExists) { Write-Host "Ya existe un servicio $ServiceName (¿restos de una corrida anterior?). Desinstálalo antes."; exit 2 }

$work = Join-Path $env:ProgramData "ErpAgentUpdateTest"
$build = Join-Path $work "build"
$keys = Join-Path $work "keys"
$keys2 = Join-Path $work "keys2"
$agent = Join-Path $work "erp-agent.exe"
$cfg = Join-Path $work "agent.yaml"
$stateFile = Join-Path $work "update\state.json"
$ldPkg = "github.com/Pepitocrackking/erp-web-bridge/packages/erp-agent/internal/version"
$apiProc = $null
$proxyProc = $null
$releaseVersions = @("2.0.0", "2.0.1", "3.0.0", "3.1.0")

function Build-Agent($out, $version, $failOnStart = "") {
  $ld = "-X $ldPkg.Version=$version"
  if ($failOnStart -ne "") { $ld += " -X $ldPkg.FailOnStart=$failOnStart" }
  Push-Location (Join-Path $repo "packages\erp-agent")
  $env:CGO_ENABLED = "0"
  go build -ldflags $ld -o $out .\cmd\erp-agent
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) { throw "falló go build ($version)" }
}
function Publish($exe, $version, $keyFile) {
  Push-Location $repo
  $out = node scripts/agent-release.mjs publish --exe $exe --version $version --url "http://localhost:$ProxyPort/dl/$(Split-Path -Leaf $exe)" --key $keyFile 2>&1
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) { throw "falló la publicación de $version : $out" }
}

try {
  # 0. Preparación -----------------------------------------------------------------------------
  if (Test-Path $work) { Remove-Item -Recurse -Force $work }
  New-Item -ItemType Directory -Path $work, $build | Out-Null
  Build-Agent $agent "1.0.0"
  Build-Agent (Join-Path $build "v2.exe") "2.0.0"
  Build-Agent (Join-Path $build "v2bad.exe") "2.0.1" "1"
  Build-Agent (Join-Path $build "v3.exe") "3.0.0"
  # Mismo tamaño que la 3.0.0 pero con un byte cambiado: el hash firmado no coincide con lo que se sirve.
  $bytes = [IO.File]::ReadAllBytes((Join-Path $build "v3.exe"))
  $bytes[$bytes.Length - 1] = $bytes[$bytes.Length - 1] -bxor 0xFF
  [IO.File]::WriteAllBytes((Join-Path $build "v3-tampered.exe"), $bytes)
  Copy-Item (Join-Path $build "v3.exe") (Join-Path $build "v31.exe")
  Check ((DiskVersion) -eq "erp-agent 1.0.0") "se compiló la 1.0.0 instalada"

  Push-Location $repo
  $k1 = node scripts/agent-release.mjs keygen --out $keys
  $k2 = node scripts/agent-release.mjs keygen --out $keys2
  Pop-Location
  $pub = ($k1 | Select-Object -Last 1).Trim()
  Check ($pub.Length -eq 44) "se generó el par de claves Ed25519 del publicador" $pub
  $key1 = Join-Path $keys "agent-release.key"
  $key2 = Join-Path $keys2 "agent-release.key"

  # API (si no está) y proxy de pruebas.
  $healthy = $false
  try { $healthy = (Invoke-RestMethod "$ApiUrl/health" -TimeoutSec 3).status -eq "ok" } catch {}
  if (-not $healthy) {
    $env:PORT = "3001"
    $apiProc = Start-Process node -ArgumentList (Join-Path $repo "apps\api\dist\main.js") -PassThru -WindowStyle Hidden `
      -RedirectStandardOutput (Join-Path $work "api.out.log") -RedirectStandardError (Join-Path $work "api.err.log")
    $healthy = Wait-Until { try { (Invoke-RestMethod "$ApiUrl/health" -TimeoutSec 3).status -eq "ok" } catch { $false } } 40
  }
  Check $healthy "la API responde en $ApiUrl"
  $proxyProc = Start-Process node -ArgumentList @((Join-Path $repo "scripts\update-test-proxy.mjs"), "--dir", $build, "--port", $ProxyPort, "--api", $ApiUrl) `
    -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $work "proxy.out.log") -RedirectStandardError (Join-Path $work "proxy.err.log")
  Check (Wait-Until { $null -ne (Proxy "/__heartbeats") } 15 1) "el proxy de pruebas responde"

  @"
api: { url: "http://localhost:$ProxyPort", api_key: "$ApiKey" }
erp: { type: mock, mock: { products: 20, customers: 5, seed: 7 } }
sync: { interval: 5s, reconcile_interval: 0s }
heartbeat: { interval: 5s }
store: { path: data/agent.db }
log: { level: info, format: json, file: data/erp-agent.log }
update:
  enabled: true
  public_key: "$pub"
  check_interval: 10s
  confirm_after: 20s
  max_attempts: 2
"@ | Set-Content -Path $cfg -Encoding ascii

  # 1. Instalar el servicio con la 1.0.0 ---------------------------------------------------------
  & $agent service install -name $ServiceName -config $cfg
  Check (($LASTEXITCODE -eq 0) -and (ServiceExists)) "service install crea el servicio con la actualización activada"
  $acl = (Get-Acl $work).Access | Where-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -eq "S-1-5-19" }
  Check ($acl -and (($acl.FileSystemRights.ToString()) -match "Modify")) "la cuenta del servicio puede modificar la carpeta del ejecutable (para renombrarlo y descargar)" ($acl.FileSystemRights)

  # 2. Dejar lotes en la cola (sincronización cortada) y arrancar -----------------------------------
  Proxy "/__sync/block" | Out-Null
  & $agent service start -name $ServiceName
  Check ($LASTEXITCODE -eq 0) "service start deja la 1.0.0 en marcha"
  $pidV1 = (SvcInfo).ProcessId
  $queued = Wait-Until { $b = LastBeat "1.0.0"; $b -and ($b.queue_depth -gt 0) } 60
  Check $queued "la 1.0.0 acumula lotes en la cola outbox (sincronización cortada) y lo informa en el latido"
  $depthBefore = [int](LastBeat "1.0.0").queue_depth
  Write-Host "       cola antes de actualizar: $depthBefore lote(s)"

  # 3. Publicar la 2.0.0: actualización 1.0.0 -> 2.0.0 por el servicio -------------------------------
  Publish (Join-Path $build "v2.exe") "2.0.0" $key1
  $swapped = Wait-Until { (DiskVersion) -eq "erp-agent 2.0.0" } 120
  Check $swapped "el ejecutable en disco pasa a ser la 2.0.0 (el servicio lo descargó, verificó, probó e intercambió)"
  $running2 = Wait-Until { $s = SvcInfo; ($s.State -eq "Running") -and ($s.ProcessId -gt 0) -and ($s.ProcessId -ne $pidV1) -and (LastBeat "2.0.0") } 120
  Check $running2 "el servicio vuelve a estar en marcha con un proceso nuevo y la 2.0.0 manda latidos"
  $b2 = LastBeat "2.0.0"
  Check ($b2.queue_depth -ge $depthBefore) "la cola outbox sobrevivió a la actualización (antes $depthBefore, ahora $($b2.queue_depth))"
  $confirmed = Wait-Until { (Note) -match "Actualizada de 1\.0\.0 a 2\.0\.0" } 90
  Check $confirmed "la 2.0.0 se confirma y el panel recibe la nota «Actualizada de 1.0.0 a 2.0.0»" (Note)
  Check ((Psql "select agent_version from organizations where slug='$OrgSlug'") -eq "2.0.0") "la API registra agent_version = 2.0.0"
  Check (-not (Test-Path "$agent.old")) "al confirmar se borra el respaldo de la versión anterior"

  # 4. La cola sobrevivida se entrega al reanudar la sincronización ---------------------------------
  $logsBefore = [int](Psql "select count(*) from sync_logs where org_id=(select id from organizations where slug='$OrgSlug')")
  Proxy "/__sync/unblock" | Out-Null
  $drained = Wait-Until { $b = LastBeat "2.0.0"; $b -and ($b.queue_depth -eq 0) } 240
  Check $drained "al reanudar la sincronización la 2.0.0 entrega los lotes que dejó la 1.0.0 (cola = 0)"
  $logsAfter = [int](Psql "select count(*) from sync_logs where org_id=(select id from organizations where slug='$OrgSlug')")
  Check ($logsAfter -gt $logsBefore) "la API recibió los lotes (sync_logs $logsBefore -> $logsAfter)"

  # 5. Rechazos: hash y firma erróneos -----------------------------------------------------------------
  $pidV2 = (SvcInfo).ProcessId
  Proxy "/__serve?name=v3.exe&as=v3-tampered.exe" | Out-Null
  Publish (Join-Path $build "v3.exe") "3.0.0" $key1
  $rejHash = Wait-Until { (Note) -match "3\.0\.0 rechazada.*SHA-256" } 90
  Check $rejHash "un binario cuyo hash no coincide con el firmado se rechaza" (Note)
  Check ((DiskVersion) -eq "erp-agent 2.0.0") "el ejecutable sigue siendo la 2.0.0 tras el hash erróneo"

  Publish (Join-Path $build "v31.exe") "3.1.0" $key2   # firmada con OTRA clave
  $rejSig = Wait-Until { (Note) -match "3\.1\.0 rechazada.*firma" } 90
  Check $rejSig "un manifiesto firmado con otra clave se rechaza" (Note)
  Check (((DiskVersion) -eq "erp-agent 2.0.0") -and ((SvcInfo).State -eq "Running") -and ((SvcInfo).ProcessId -eq $pidV2)) "el servicio no se reinició ni cambió de versión por los rechazos"
  Check (-not (Test-Path (Join-Path $work "update\staged\erp-agent-3.0.0.exe")) -and -not (Test-Path (Join-Path $work "update\staged\erp-agent-3.1.0.exe"))) "no quedó ningún ejecutable rechazado en la carpeta de preparación"

  # 6. Una versión que no arranca revierte sola -----------------------------------------------------------
  Psql "update agent_releases set is_active=false where version in ('3.0.0','3.1.0') and platform='windows-amd64'" | Out-Null
  Publish (Join-Path $build "v2bad.exe") "2.0.1" $key1
  $swappedBad = Wait-Until { (DiskVersion) -eq "erp-agent 2.0.1" } 120
  Check $swappedBad "el servicio instala la 2.0.1 (la que no arranca)"
  $reverted = Wait-Until { ((DiskVersion) -eq "erp-agent 2.0.0") -and ((SvcInfo).State -eq "Running") -and ((Note) -match "Revertida a 2\.0\.0") } 300 5
  Check $reverted "tras sus arranques fallidos se revierte sola a la 2.0.0 y el servicio vuelve a estar en marcha" "disco=$(DiskVersion) estado=$((SvcInfo).State) nota=$(Note)"
  $st = Get-Content $stateFile -Raw | ConvertFrom-Json
  Check ($st.blocked -contains "2.0.1") "la versión que falló queda bloqueada (no se reinstala)" ($st.blocked -join ",")
  Check (Test-Path "$agent.failed") "el ejecutable fallido se conserva como erp-agent.exe.failed para diagnóstico"
  $logTxt = Get-Content (Join-Path $work "data\erp-agent.log") -Raw
  Check (($logTxt -match "la versión nueva no arrancó") -and ($logTxt -match "fallo de arranque simulado")) "el log cuenta lo ocurrido (fallos de arranque y reversión)"
  $stable = -not (Wait-Until { (DiskVersion) -ne "erp-agent 2.0.0" } 40)
  Check $stable "pasado un tiempo no vuelve a instalar la versión mala"
  $b3 = LastBeat "2.0.0"
  Check ($b3.update_note -match "Revertida a 2\.0\.0") "el latido de la 2.0.0 informa la reversión al panel" $b3.update_note

  # 7. Detener y desinstalar ---------------------------------------------------------------------------------
  & $agent service stop -name $ServiceName
  Check (($LASTEXITCODE -eq 0) -and ((Get-Service $ServiceName).Status -eq "Stopped")) "service stop detiene el servicio actualizado"
  & $agent service uninstall -name $ServiceName
  Check (($LASTEXITCODE -eq 0) -and -not (ServiceExists)) "service uninstall elimina el servicio"
}
catch { Write-Host "FALLO  excepción: $_"; $failures++ }
finally {
  if (ServiceExists) { sc.exe stop $ServiceName | Out-Null; Start-Sleep 3; sc.exe delete $ServiceName | Out-Null }
  if ($proxyProc) { Stop-Process -Id $proxyProc.Id -Force -ErrorAction SilentlyContinue }
  if ($apiProc) { Stop-Process -Id $apiProc.Id -Force -ErrorAction SilentlyContinue }
  $vers = ($releaseVersions | ForEach-Object { "'$_'" }) -join ","
  Psql "delete from agent_releases where version in ($vers) and platform='windows-amd64'" | Out-Null
  Psql "update organizations set agent_update_note=null where slug='$OrgSlug'" | Out-Null
  Start-Sleep 2
  if (Test-Path $work) { Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue }
}
if ($failures -eq 0) { Write-Host "`nTODO OK"; exit 0 } else { Write-Host "`n$failures comprobación(es) fallaron"; exit 1 }
