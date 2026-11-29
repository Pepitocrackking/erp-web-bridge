# Control del sandbox de Odoo Community 17 en Docker (Fase 12). Variante PowerShell de odoo-sandbox.sh.
# Uso: powershell -File scripts\odoo-sandbox.ps1 {up|seed|reset|status|down}
param([Parameter(Position = 0)][string]$Action = "")
$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$port = if ($env:ODOO_HOST_PORT) { $env:ODOO_HOST_PORT } else { "18069" }
if (-not $env:ODOO_URL) { $env:ODOO_URL = "http://localhost:$port" }

function Invoke-Dc { docker compose --profile odoo @args; if ($LASTEXITCODE -ne 0) { throw "docker compose $args falló" } }

function Wait-Odoo {
  for ($i = 0; $i -lt 200; $i++) {
    try { Invoke-WebRequest -UseBasicParsing "$($env:ODOO_URL)/web/login" -TimeoutSec 5 | Out-Null; return } catch { Start-Sleep 3 }
  }
  throw "Odoo no respondió en $($env:ODOO_URL)"
}

switch ($Action) {
  "up" {
    Invoke-Dc up -d odoo-db
    Invoke-Dc run --rm odoo-init
    Invoke-Dc up -d odoo
    Wait-Odoo
    node infra/odoo-sandbox/tools/seed.mjs
    Write-Host "Sandbox listo en $($env:ODOO_URL) (base ODOO_DEMO)"
  }
  "seed" { node infra/odoo-sandbox/tools/seed.mjs }
  "reset" {
    Invoke-Dc up -d odoo-db
    docker compose --profile odoo stop odoo | Out-Null
    docker exec odoo-db psql -U odoo -d postgres -c 'DROP DATABASE IF EXISTS "ODOO_DEMO" WITH (FORCE)'
    Invoke-Dc run --rm odoo-init
    Invoke-Dc up -d odoo
    Wait-Odoo
    node infra/odoo-sandbox/tools/seed.mjs
    Write-Host "Sandbox restaurado"
  }
  "status" { node infra/odoo-sandbox/tools/status.mjs }
  "down" { Invoke-Dc stop odoo odoo-db }
  default { Write-Host "Uso: odoo-sandbox.ps1 {up|seed|reset|status|down}"; exit 2 }
}
