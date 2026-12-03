<#
.SYNOPSIS
  Instala (o desinstala) el agente del puente ERP-web en este equipo de Windows.

.DESCRIPTION
  Verifica que los archivos del paquete no estén dañados (SHA256SUMS), pide permisos de administrador si hacen falta y
  ejecuta el asistente `erp-agent setup`, que comprueba todo ANTES de instalar, instala el servicio con los secretos
  cifrados y espera a que la nube lo vea conectado. Si algo falla, no deja nada instalado.

  La clave del agente y la contraseña de la base NO se pasan como parámetros: el asistente las pide sin mostrarlas (o las
  toma de ERP_AGENT_API_KEY y ERP_AGENT_DB_PASSWORD si abres PowerShell ya como administrador).

.EXAMPLE
  .\install.ps1 -ApiUrl https://api.tu-tienda.com -Erp saint -Server 192.168.1.10 -Database SAINT01 -User erp_agent

.EXAMPLE
  .\install.ps1 -CheckOnly -ApiUrl https://api.tu-tienda.com -Erp saint -Server 192.168.1.10 -Database SAINT01 -User erp_agent

.EXAMPLE
  .\install.ps1 -Uninstall            # quita el servicio y el ejecutable; conserva la configuración y los datos
#>
[CmdletBinding()]
param(
  [string]$ApiUrl,
  [ValidateSet('saint', 'odoo', 'chrystal')][string]$Erp,
  [string]$Server,
  [int]$Port,
  [string]$Instance,
  [string]$Database,
  [string]$User,
  [ValidateSet('trust', 'true', 'disable')][string]$Encrypt,
  [string]$OdooUrl,
  [string]$Mapping,
  [string]$Dir,
  [string]$BinDir,
  [string]$ServiceName,
  [string]$Wait,
  [switch]$Orders,
  [switch]$CheckOnly,
  [switch]$NoService,
  [switch]$Keep,
  [switch]$Yes,
  [switch]$Force,
  [switch]$Uninstall,
  [switch]$RemoveData
)

$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$exe = Join-Path $here 'erp-agent.exe'

function Test-Admin {
  $id = [Security.Principal.WindowsIdentity]::GetCurrent()
  return (New-Object Security.Principal.WindowsPrincipal $id).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# 1) Integridad: cada archivo del paquete debe coincidir con SHA256SUMS. Detecta una descarga incompleta o dañada. NO
#    prueba quién lo preparó: para eso compara la suma del .zip con la que te mandó quien lo preparó, por otro canal.
$sums = Join-Path $here 'SHA256SUMS'
if (-not (Test-Path $sums)) { Write-Error 'Falta SHA256SUMS: el paquete está incompleto. Descomprímelo de nuevo.'; exit 2 }
$bad = @()
foreach ($line in Get-Content -Encoding UTF8 $sums) {
  if ($line -notmatch '^([0-9a-fA-F]{64}) \*(.+)$') { continue }
  $expected, $rel = $Matches[1].ToLower(), $Matches[2]
  $path = Join-Path $here ($rel -replace '/', '\')
  if (-not (Test-Path $path)) { $bad += "falta: $rel"; continue }
  $actual = (Get-FileHash -Algorithm SHA256 -Path $path).Hash.ToLower()
  if ($actual -ne $expected) { $bad += "distinto: $rel" }
}
if ($bad.Count -gt 0) {
  Write-Host 'El paquete está dañado o incompleto; NO se instala nada:' -ForegroundColor Red
  $bad | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
  exit 2
}
Write-Host 'Paquete verificado (las sumas SHA-256 coinciden).' -ForegroundColor Green
Get-ChildItem -Path $here -Recurse -File | Unblock-File -ErrorAction SilentlyContinue

# 2) Argumentos para el asistente.
$flags = New-Object System.Collections.Generic.List[string]
$flags.Add('setup')
function Add-Opt([string]$name, $value) { if ($null -ne $value -and "$value" -ne '') { $flags.Add($name); $flags.Add("$value") } }
Add-Opt '-api-url' $ApiUrl; Add-Opt '-erp' $Erp; Add-Opt '-server' $Server
if ($PSBoundParameters.ContainsKey('Port')) { Add-Opt '-port' $Port }
Add-Opt '-instance' $Instance; Add-Opt '-database' $Database; Add-Opt '-user' $User; Add-Opt '-encrypt' $Encrypt
Add-Opt '-odoo-url' $OdooUrl; Add-Opt '-mapping' $Mapping; Add-Opt '-dir' $Dir; Add-Opt '-bin-dir' $BinDir
Add-Opt '-service-name' $ServiceName; Add-Opt '-wait' $Wait
foreach ($pair in @(@('Orders', '-orders'), @('CheckOnly', '-check-only'), @('NoService', '-no-service'), @('Keep', '-keep'),
    @('Yes', '-yes'), @('Force', '-force'), @('Uninstall', '-uninstall'), @('RemoveData', '-remove-data'))) {
  if ($PSBoundParameters.ContainsKey($pair[0]) -and $PSBoundParameters[$pair[0]]) { $flags.Add($pair[1]) }
}

# 3) Permisos: instalar o desinstalar el servicio exige administrador; solo comprobar, no.
$needsAdmin = -not ($CheckOnly -or $NoService)
if ($needsAdmin -and -not (Test-Admin)) {
  if ($env:ERP_AGENT_API_KEY -or $env:ERP_AGENT_DB_PASSWORD) {
    Write-Host 'Abre PowerShell COMO ADMINISTRADOR y vuelve a correr este script: las variables ERP_AGENT_* no pasan a la ventana elevada.' -ForegroundColor Red
    exit 1
  }
  Write-Host 'Se necesitan permisos de administrador: acepta la ventana de Windows (UAC). La clave y la contraseña se piden en la ventana nueva.'
  $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"")
  foreach ($k in $PSBoundParameters.Keys) {
    $v = $PSBoundParameters[$k]
    if ($v -is [System.Management.Automation.SwitchParameter]) { if ($v) { $argList += "-$k" } }
    else { $argList += "-$k"; $argList += "`"$v`"" }
  }
  $p = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList $argList -Verb RunAs -Wait -PassThru
  exit $p.ExitCode
}

# 4) El asistente hace el resto. Su código de salida: 0 bien, 1 una comprobación falló (no se instaló nada), 2 faltan datos.
& $exe @flags
exit $LASTEXITCODE
