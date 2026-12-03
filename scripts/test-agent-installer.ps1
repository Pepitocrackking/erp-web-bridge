<#
.SYNOPSIS
  Prueba real del instalador del agente (Fase 23): arma el paquete, lo descomprime y lo instala con install.ps1 como
  lo haría un comercio, contra la API local y el sandbox de Saint (Docker).

.DESCRIPTION
  Necesita PowerShell como administrador, la API compilada y corriendo (por defecto http://localhost:3001, con la ruta
  /v1/agent/status), Supabase local, el contenedor `saint-sql` (bash scripts/saint-sandbox.sh up), Go y Node. La variable de
  entorno SAINT_AGENT_TEST_DSN (la del login restringido erp_agent del sandbox) da el servidor, el puerto, la base y la
  contraseña; no hay secretos escritos en este archivo.

  Crea y borra: una organización de prueba en la nube local (e2e-installer), el servicio ErpAgentInstTest, las carpetas
  C:\ProgramData\ErpAgentInstTest y C:\Program Files\ErpAgentInstTest, un login SQL temporal con permisos de más y los
  borradores que el agente deje en el sandbox.

  Salida: una línea por comprobación (OK / FALLO) y código de salida 0 solo si todas pasan.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\test-agent-installer.ps1
#>
param(
  [string]$ApiUrl = "http://localhost:3001",
  [string]$ServiceName = "ErpAgentInstTest",
  [string]$OrgSlug = "e2e-installer",
  [string]$SupabaseContainer = "supabase_db_erp-web-bridge",
  [string]$SandboxContainer = "saint-sql"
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

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Write-Host "Esta prueba necesita PowerShell como administrador."; exit 2 }
if (ServiceExists) { Write-Host "Ya existe un servicio $ServiceName (¿restos de una corrida anterior?). Desinstálalo antes."; exit 2 }
$dsnText = $env:SAINT_AGENT_TEST_DSN
if (-not $dsnText) { Write-Host "Define SAINT_AGENT_TEST_DSN (el login erp_agent del sandbox de Saint)."; exit 2 }
$dsn = [uri]$dsnText
$dbUser, $dbPass = $dsn.UserInfo -split ":", 2
$dbPass = [uri]::UnescapeDataString($dbPass)
Add-Type -AssemblyName System.Web
$dbName = [System.Web.HttpUtility]::ParseQueryString($dsn.Query)["database"]
if (-not $dbName) { Write-Host "SAINT_AGENT_TEST_DSN no trae ?database=..."; exit 2 }

$dataDir = Join-Path $env:ProgramData "ErpAgentInstTest"
$binDir = Join-Path $env:ProgramFiles "ErpAgentInstTest"
$work = Join-Path $env:TEMP ("erp-installer-test-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$apiKey = "erp_inst_" + ([guid]::NewGuid().ToString("N"))
$unsafeLogin = "erp_agent_unsafe"
$unsafePass = "Ux!" + ([guid]::NewGuid().ToString("N")) + "9"
$webOrderId = $null

function Psql($sql) { (docker exec -i $SupabaseContainer psql -U postgres -v ON_ERROR_STOP=1 -t -A -q -c $sql 2>&1 | Out-String).Trim() }
function Sql($db, $sql) {
  # Windows PowerShell 5.1 no escapa las comillas dobles de un argumento para un programa externo: se escapan a mano (\"),
  # si no, bash recibe el guion sin comillas y sqlcmd interpreta mal el nombre de la base y la consulta.
  $script = '/opt/mssql-tools18/bin/sqlcmd -C -S localhost -U sa -P \"$MSSQL_SA_PASSWORD\" -d \"$1\" -h -1 -W -b -Q \"SET NOCOUNT ON; $2\"'
  (docker exec $SandboxContainer bash -c $script _ $db $sql 2>&1 | Out-String).Trim()
}
$protected = "SAFACT", "SAITEMFAC", "SAACXC", "SACLIE", "SAPROD", "SAEXIS"
function Fingerprint {
  $h = @{}
  foreach ($t in $protected) { $h[$t] = Sql $dbName "SELECT CAST(COUNT(*) AS VARCHAR(20)) + '|' + CAST(ISNULL(CHECKSUM_AGG(CHECKSUM(*)), 0) AS VARCHAR(20)) FROM $t" }
  return $h
}
function NothingInstalled { (-not (ServiceExists)) -and (-not (Test-Path $dataDir)) -and (-not (Test-Path $binDir)) }

# Ejecuta install.ps1 del paquete como un proceso aparte y devuelve @{ Code; Out }. Los secretos van por entorno.
function RunInstaller([string]$folder, [string[]]$extra, [string]$key = $apiKey, [string]$pass = $dbPass, [int]$port = $dsn.Port) {
  $outFile = Join-Path $work "out.txt"; $errFile = Join-Path $work "err.txt"
  $argv = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "`"$(Join-Path $folder 'install.ps1')`"") + $extra
  $env:ERP_AGENT_API_KEY = $key; $env:ERP_AGENT_DB_PASSWORD = $pass
  try {
    $p = Start-Process -FilePath "powershell.exe" -ArgumentList $argv -NoNewWindow -Wait -PassThru -RedirectStandardOutput $outFile -RedirectStandardError $errFile
  } finally { Remove-Item Env:ERP_AGENT_API_KEY, Env:ERP_AGENT_DB_PASSWORD -ErrorAction SilentlyContinue }
  # Go escribe UTF-8; Get-Content lo leería como ANSI y los acentos no coincidirían con los patrones.
  $read = { param($f) if (Test-Path $f) { [IO.File]::ReadAllText($f, [Text.Encoding]::UTF8) } else { "" } }
  return @{ Code = $p.ExitCode; Out = ((& $read $outFile) + (& $read $errFile)) }
}
function BaseArgs([int]$port = $dsn.Port) {
  @("-Yes", "-ApiUrl", $ApiUrl, "-Erp", "saint", "-Server", $dsn.Host, "-Port", "$port", "-Database", $dbName, "-User", $dbUser,
    "-Encrypt", "disable", "-Dir", "`"$dataDir`"", "-BinDir", "`"$binDir`"", "-ServiceName", $ServiceName, "-Wait", "2m")
}
function Leaks([string]$text) {
  foreach ($secret in $apiKey, $dbPass, $unsafePass) {
    if ($secret -and $secret.Length -ge 4 -and $text.Contains($secret)) { return $true }
  }
  return $false
}

try {
  New-Item -ItemType Directory -Path $work | Out-Null

  # 0. Preparación: paquete real, organización de prueba y huella de lo fiscal.
  Write-Host "--- preparando: paquete, organización y huella del sandbox"
  $build = node (Join-Path $repo "scripts\build-agent-package.mjs") --version 0.0.9 --out $work 2>&1 | Out-String
  $zip = Join-Path $work "erp-agent-0.0.9.zip"
  Check (Test-Path $zip) "se arma el paquete con el ejecutable real" $build
  Expand-Archive -LiteralPath $zip -DestinationPath $work
  $pkg = Join-Path $work "erp-agent-0.0.9"
  Check ((Test-Path (Join-Path $pkg "erp-agent.exe")) -and (Test-Path (Join-Path $pkg "install.ps1")) -and (Test-Path (Join-Path $pkg "mappings\mapping.saint.yaml"))) "el paquete trae ejecutable, install.ps1 y los mapeos"

  Psql "delete from public.organizations where slug = '$OrgSlug'" | Out-Null
  Psql "insert into public.organizations (name, slug, erp_type, api_key_hash) values ('Instalador de prueba', '$OrgSlug', 'saint', encode(extensions.digest('$apiKey','sha256'),'hex'))" | Out-Null
  $before = Fingerprint
  $invalid = @($before.Values | Where-Object { $_ -notmatch '^\d+\|-?\d+$' })
  Check ($invalid.Count -eq 0) "huella de las tablas fiscales y maestras tomada" ($before | Out-String)
  if ($invalid.Count -gt 0) { throw "sin huella válida no se puede seguir" }

  # 1. Casos de rechazo: no instalan nada.
  Write-Host "--- casos de rechazo (no debe quedar nada instalado)"
  $r = RunInstaller $pkg (BaseArgs) "clave-que-no-existe-0123456789"
  Check (($r.Code -eq 1) -and ($r.Out -match "rechazó la clave") -and (NothingInstalled) -and -not (Leaks $r.Out)) "clave mala: se detiene antes de instalar, explica y no deja nada" "código $($r.Code)`n$($r.Out)"

  $r = RunInstaller $pkg (BaseArgs 14999)
  Check (($r.Code -eq 1) -and ($r.Out -match "FALLO") -and ($r.Out -match "ERP") -and (NothingInstalled) -and -not (Leaks $r.Out)) "ERP caído (puerto equivocado): se detiene y no deja nada" "código $($r.Code)`n$($r.Out)"

  $r = RunInstaller $pkg (BaseArgs) $apiKey "contrasena-equivocada-777"
  Check (($r.Code -eq 1) -and ($r.Out -match "Login failed") -and ($r.Out -notmatch "contrasena-equivocada-777") -and (NothingInstalled)) "contraseña mala: el error del controlador no repite la contraseña" "código $($r.Code)`n$($r.Out)"

  Sql "master" "IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = '$unsafeLogin') DROP LOGIN $unsafeLogin" | Out-Null
  Sql "master" "CREATE LOGIN $unsafeLogin WITH PASSWORD = N'$unsafePass', CHECK_POLICY = OFF" | Out-Null
  Sql $dbName "CREATE USER $unsafeLogin FOR LOGIN $unsafeLogin; ALTER ROLE db_datareader ADD MEMBER $unsafeLogin; ALTER ROLE db_datawriter ADD MEMBER $unsafeLogin" | Out-Null
  $unsafeArgs = (BaseArgs) | ForEach-Object { $_ }
  $unsafeArgs[$unsafeArgs.IndexOf("-User") + 1] = $unsafeLogin
  $r = RunInstaller $pkg $unsafeArgs $apiKey $unsafePass
  Check (($r.Code -eq 1) -and ($r.Out -match "puede escribir fuera de los borradores") -and ($r.Out -match "NO se instaló nada") -and (NothingInstalled) -and -not (Leaks $r.Out)) "login con permisos de más: se detiene antes de instalar" "código $($r.Code)`n$($r.Out)"
  Sql $dbName "DROP USER $unsafeLogin" | Out-Null
  Sql "master" "DROP LOGIN $unsafeLogin" | Out-Null

  $r = RunInstaller $pkg (BaseArgs) "" ""
  Check (($r.Code -eq 2) -and ($r.Out -match "faltan datos") -and (NothingInstalled)) "faltan la clave y la contraseña: pide los datos y no instala" "código $($r.Code)`n$($r.Out)"

  $bad = Join-Path $work "manipulado"; Copy-Item -Recurse $pkg $bad
  [IO.File]::AppendAllText((Join-Path $bad "erp-agent.exe"), "x")
  $r = RunInstaller $bad (BaseArgs)
  # Sin acentos en el patrón: al redirigir la salida de PowerShell a un archivo, la consola los pierde («da?ado»).
  Check (($r.Code -eq 2) -and ($r.Out -match "NO se instala nada") -and ($r.Out -match "distinto: erp-agent\.exe") -and (NothingInstalled)) "ejecutable manipulado: install.ps1 se niega" "código $($r.Code)`n$($r.Out)"

  $r = RunInstaller $pkg ((BaseArgs) + @("-CheckOnly"))
  Check (($r.Code -eq 0) -and ($r.Out -match "311 productos y 48 clientes") -and (NothingInstalled)) "-CheckOnly: comprueba todo y no escribe nada" "código $($r.Code)`n$($r.Out)"

  # 2. Instalación feliz.
  Write-Host "--- instalación completa desde el paquete"
  $r = RunInstaller $pkg ((BaseArgs) + @("-Orders"))
  Check ($r.Code -eq 0) "install.ps1 termina bien (código 0)" "código $($r.Code)`n$($r.Out)"
  Check ($r.Out -match "Conectado, versión 0\.0\.9") "dice «Conectado» con la versión del paquete" $r.Out
  Check (-not (Leaks $r.Out)) "ninguna línea de la salida contiene la clave ni la contraseña"
  $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
  Check (($null -ne $svc) -and ($svc.Status -eq "Running")) "el servicio $ServiceName queda en marcha"
  $wmi = Get-CimInstance Win32_Service -Filter "Name='$ServiceName'"
  Check (($wmi.StartName -eq "NT AUTHORITY\LocalService") -and ($wmi.StartMode -eq "Auto")) "corre como LocalService con arranque automático" "$($wmi.StartName) / $($wmi.StartMode)"
  Check ($wmi.PathName -like "*Program Files*ErpAgentInstTest*erp-agent.exe*") "el servicio usa el ejecutable copiado a Program Files" $wmi.PathName
  Check (-not (Leaks $wmi.PathName)) "la línea de comandos del servicio no lleva secretos" $wmi.PathName
  Check ((Test-Path (Join-Path $binDir "erp-agent.exe")) -and (Test-Path (Join-Path $dataDir "agent.yaml")) -and (Test-Path (Join-Path $dataDir "mapping.saint.yaml"))) "ejecutable en Program Files; configuración y mapeo en ProgramData"
  $yaml = Get-Content (Join-Path $dataDir "agent.yaml") -Raw
  $secretLines = ($yaml -split "`n" | Where-Object { $_ -match 'api_key|dsn' } | ForEach-Object { ($_ -replace '(dpapi:.{6}).*', '$1...') }) -join " | "
  Check (($yaml -match 'api_key:\s*"?dpapi:') -and ($yaml -match 'dsn:\s*"?dpapi:') -and -not (Leaks $yaml)) "agent.yaml tiene la clave y la DSN cifradas (dpapi:) y ninguna en claro" $secretLines
  Check ($yaml -match "orders:\s+enabled: true") "con -Orders quedó orders.enabled: true"
  $acl = (Get-Acl (Join-Path $dataDir "agent.yaml")).Access | ForEach-Object { "$($_.IdentityReference)" }
  Check (-not ($acl -match "Users|Everyone|Usuarios|Todos")) "agent.yaml no es legible por usuarios corrientes" ($acl -join ", ")
  $binAcl = (Get-Acl $binDir).Access | Where-Object { $_.FileSystemRights -match "Write|Modify|FullControl" } | ForEach-Object { "$($_.IdentityReference)" }
  Check (-not ($binAcl -match "Users|Everyone|Usuarios|Todos|LOCAL SERVICE|LocalService")) "solo administradores escriben en la carpeta del ejecutable" ($binAcl -join ", ")
  $logFile = Join-Path $dataDir "data\erp-agent.log"
  Check ((Wait-Until { Test-Path $logFile } 30) -and -not (Leaks (Get-Content $logFile -Raw))) "el registro del agente existe y no tiene secretos"

  Check ((Psql "select last_heartbeat_at > now() - interval '2 minutes' from public.organizations where slug = '$OrgSlug'") -eq "t") "la nube recibió el latido del servicio"
  Check ((Wait-Until { (Psql "select count(*) from public.products p join public.organizations o on o.id = p.org_id where o.slug = '$OrgSlug'") -eq "311" } 90)) "el catálogo del sandbox (311 productos) llegó a la nube"
  Check ((Psql "select count(*) from public.b2b_customers c join public.organizations o on o.id = c.org_id where o.slug = '$OrgSlug'") -eq "48") "los 48 clientes llegaron a la nube"

  # 3. Un pedido web baja como borrador y lo fiscal no cambia.
  Write-Host "--- pedido web -> borrador en Saint"
  $webOrderId = Psql "insert into public.web_orders (org_id, customer_id, status, total_usd, exchange_rate_used, items) select o.id, c.id, 'pending_sync', 5, 1, jsonb_build_array(jsonb_build_object('sku', p.erp_sku, 'quantity', 1, 'unit_price_usd', 5)) from public.organizations o join public.b2b_customers c on c.org_id = o.id and c.erp_customer_code = 'C00001' join public.products p on p.org_id = o.id and p.is_active and p.stock > 5 where o.slug = '$OrgSlug' order by p.erp_sku limit 1 returning id"
  $webOrderId = ($webOrderId -split "`n")[0].Trim()
  Check ($webOrderId -match '^[0-9a-f-]{36}$') "se crea un pedido web pendiente" $webOrderId
  Check (Wait-Until { (Psql "select status from public.web_orders where id = '$webOrderId'") -eq "synced_to_erp" } 120) "el agente instalado lo lleva al ERP (synced_to_erp)"
  $header = Sql $dbName "SELECT Estado + '|' + CodClie FROM SAPEDIDO WHERE NumeroWeb = '$webOrderId'"
  Check ($header -eq "B|C00001") "en Saint queda UN borrador (estado B) del cliente correcto" $header
  $after = Fingerprint
  Check ((($protected | Where-Object { $before[$_] -ne $after[$_] }).Count -eq 0)) "las tablas fiscales y maestras del sandbox quedaron idénticas" (($protected | ForEach-Object { "$_ $($before[$_]) -> $($after[$_])" }) -join "; ")

  # 4. Volver a correr el instalador sobre una instalación existente no la rompe.
  Write-Host "--- reinstalación"
  $r = RunInstaller $pkg ((BaseArgs) + @("-Force"))
  Check (($r.Code -eq 0) -and ($r.Out -match "reinstalando el servicio") -and ($r.Out -match "Conectado")) "reinstalar sobre una instalación existente funciona" "código $($r.Code)`n$($r.Out)"
  Check (((Get-Service -Name $ServiceName).Status -eq "Running") -and (Test-Path (Join-Path $dataDir "data\agent.db"))) "sigue en marcha y conserva su base local"
  Check ((Psql "select count(*) from public.web_orders where org_id = (select id from public.organizations where slug = '$OrgSlug')") -eq "1") "no se duplicó ningún pedido"

  # 5. Desinstalar.
  Write-Host "--- desinstalación"
  $r = RunInstaller $pkg @("-Uninstall", "-Dir", "`"$dataDir`"", "-BinDir", "`"$binDir`"", "-ServiceName", $ServiceName)
  Check (($r.Code -eq 0) -and -not (ServiceExists) -and -not (Test-Path $binDir)) "-Uninstall quita el servicio y el ejecutable" "código $($r.Code)`n$($r.Out)"
  Check ((Test-Path (Join-Path $dataDir "agent.yaml")) -and (Test-Path (Join-Path $dataDir "data\agent.db"))) "la configuración y los datos se conservan"
  $r = RunInstaller $pkg @("-Uninstall", "-RemoveData", "-Dir", "`"$dataDir`"", "-BinDir", "`"$binDir`"", "-ServiceName", $ServiceName)
  Check (($r.Code -eq 0) -and (NothingInstalled)) "-Uninstall -RemoveData deja el equipo sin nada" "código $($r.Code)`n$($r.Out)"
}
finally {
  # Limpieza: tolerante, siempre.
  if (ServiceExists) { sc.exe stop $ServiceName | Out-Null; Start-Sleep -Seconds 2; sc.exe delete $ServiceName | Out-Null }
  foreach ($p in $dataDir, $binDir, $work) { if (Test-Path $p) { Remove-Item -Recurse -Force $p -ErrorAction SilentlyContinue } }
  Sql "master" "IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = '$unsafeLogin') BEGIN IF EXISTS (SELECT 1 FROM $dbName.sys.database_principals WHERE name = '$unsafeLogin') EXEC('USE $dbName; DROP USER $unsafeLogin'); DROP LOGIN $unsafeLogin END" | Out-Null
  if ($webOrderId) { Sql $dbName "DELETE FROM SAITEMPED WHERE NumeroD IN (SELECT NumeroD FROM SAPEDIDO WHERE NumeroWeb = '$webOrderId'); DELETE FROM SAPEDIDO WHERE NumeroWeb = '$webOrderId'" | Out-Null }
  Psql "delete from public.organizations where slug = '$OrgSlug'" | Out-Null
}

Write-Host ""
if ($failures -eq 0) { Write-Host "TODO OK"; exit 0 } else { Write-Host "$failures comprobación(es) FALLARON"; exit 1 }
