# Control del sandbox SUPUESTO de Chrystal (PostgreSQL en Docker, Fase 13). Variante PowerShell de chrystal-sandbox.sh.
# Uso: powershell -File scripts\chrystal-sandbox.ps1 {up|reset|status|down}
param([Parameter(Position = 0)][string]$Action = "")
$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$port = if ($env:CHRYSTAL_HOST_PORT) { $env:CHRYSTAL_HOST_PORT } else { "15432" }

function Invoke-Dc { docker compose --profile chrystal @args; if ($LASTEXITCODE -ne 0) { throw "docker compose $args falló" } }

function Wait-Chrystal {
  for ($i = 0; $i -lt 60; $i++) {
    if ((docker inspect -f '{{.State.Health.Status}}' chrystal-db 2>$null) -eq "healthy") { return }
    Start-Sleep 2
  }
  throw "chrystal-db no llegó a healthy"
}

function Invoke-AdminSql($sql) { docker exec -i chrystal-db psql -U chrystal -d chrystal_demo -v ON_ERROR_STOP=1 -t -A -c $sql }

switch ($Action) {
  "up" { Invoke-Dc up -d chrystal-db; Wait-Chrystal; Write-Host "Sandbox listo en localhost:$port (base chrystal_demo, rol erp_agent)" }
  "reset" {
    docker compose --profile chrystal rm -sfv chrystal-db | Out-Null
    docker volume rm erp-web-bridge_chrystal-db-data 2>$null | Out-Null
    Invoke-Dc up -d chrystal-db
    Wait-Chrystal
    Write-Host "Sandbox restaurado al seed original"
  }
  "status" {
    Wait-Chrystal
    Invoke-AdminSql "select 'articulos: ' || count(*) from articulos"
    Invoke-AdminSql "select 'clientes: ' || count(*) from clientes"
    Invoke-AdminSql "select 'borradores: ' || count(*) from pedidos_web"
  }
  "down" { Invoke-Dc stop chrystal-db }
  default { Write-Host "Uso: chrystal-sandbox.ps1 {up|reset|status|down}"; exit 2 }
}
