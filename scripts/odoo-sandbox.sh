#!/usr/bin/env bash
# Control del sandbox de Odoo Community 17 en Docker (Fase 12).
# Uso: bash scripts/odoo-sandbox.sh {up|seed|reset|status|down}
#   up      levanta PostgreSQL y Odoo, crea la base ODOO_DEMO (la primera vez tarda ~2 min) y carga los datos
#   seed    (re)carga los datos y el usuario del agente; idempotente
#   reset   BORRA la base ODOO_DEMO y la deja como al principio (vuelve a tardar ~3 min)
#   status  muestra la versión y cuántos productos y clientes hay
#   down    detiene los contenedores y conserva los datos (`docker compose --profile odoo down -v` los borra)
# Odoo queda en http://localhost:${ODOO_HOST_PORT:-18069} (admin / admin; agente: erp_agent / agent_demo_2026).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export MSYS_NO_PATHCONV=1
DC=(docker compose --profile odoo)
export ODOO_URL="${ODOO_URL:-http://localhost:${ODOO_HOST_PORT:-18069}}"

wait_http() {
  for _ in $(seq 1 100); do
    curl -fs --max-time 5 "$ODOO_URL/web/login" >/dev/null && return 0
    sleep 3
  done
  echo "Odoo no respondió en $ODOO_URL" >&2
  return 1
}

case "${1:-}" in
  up)
    "${DC[@]}" up -d odoo-db
    "${DC[@]}" run --rm odoo-init
    "${DC[@]}" up -d odoo
    wait_http
    node infra/odoo-sandbox/tools/seed.mjs
    echo "Sandbox listo en $ODOO_URL (base ODOO_DEMO)"
    ;;
  seed)
    node infra/odoo-sandbox/tools/seed.mjs
    ;;
  reset)
    "${DC[@]}" up -d odoo-db
    "${DC[@]}" stop odoo >/dev/null 2>&1 || true
    docker exec odoo-db psql -U odoo -d postgres -c "DROP DATABASE IF EXISTS \"ODOO_DEMO\" WITH (FORCE)"
    "${DC[@]}" run --rm odoo-init
    "${DC[@]}" up -d odoo
    wait_http
    node infra/odoo-sandbox/tools/seed.mjs
    echo "Sandbox restaurado"
    ;;
  status)
    node infra/odoo-sandbox/tools/status.mjs
    ;;
  down)
    "${DC[@]}" stop odoo odoo-db
    ;;
  *)
    sed -n '2,10p' "$0"
    exit 2
    ;;
esac
