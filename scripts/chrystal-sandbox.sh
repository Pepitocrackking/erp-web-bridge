#!/usr/bin/env bash
# Control del sandbox SUPUESTO de Chrystal (PostgreSQL en Docker, Fase 13). NO está validado contra un Chrystal real.
# Uso: bash scripts/chrystal-sandbox.sh {up|reset|status|psql|down}
#   up      levanta PostgreSQL y carga esquema, datos y el rol del agente (solo al crear el volumen)
#   reset   BORRA el volumen y lo recrea con el seed original
#   status  muestra cuántos artículos, clientes y borradores hay
#   psql    abre psql como propietario (admin); admite una sentencia: psql -c "select 1"
#   down    detiene el contenedor y conserva los datos
# Conexión del agente: postgres://erp_agent:agent_demo_2026@localhost:15432/chrystal_demo
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export MSYS_NO_PATHCONV=1
DC=(docker compose --profile chrystal)

wait_ready() {
  for _ in $(seq 1 60); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' chrystal-db 2>/dev/null || true)" = healthy ] && return 0
    sleep 2
  done
  echo "chrystal-db no llegó a healthy" >&2
  return 1
}

admin_psql() { docker exec -i chrystal-db psql -U chrystal -d chrystal_demo -v ON_ERROR_STOP=1 "$@"; }

case "${1:-}" in
  up)
    "${DC[@]}" up -d chrystal-db
    wait_ready
    echo "Sandbox listo en localhost:${CHRYSTAL_HOST_PORT:-15432} (base chrystal_demo, rol erp_agent)"
    ;;
  reset)
    "${DC[@]}" rm -sfv chrystal-db >/dev/null
    docker volume rm erp-web-bridge_chrystal-db-data >/dev/null 2>&1 || true
    "${DC[@]}" up -d chrystal-db
    wait_ready
    echo "Sandbox restaurado al seed original"
    ;;
  status)
    wait_ready
    admin_psql -t -A -c "select 'articulos: ' || count(*) || ' (activos ' || count(*) filter (where activo = 'S') || ')' from articulos"
    admin_psql -t -A -c "select 'clientes: ' || count(*) from clientes"
    admin_psql -t -A -c "select 'borradores: ' || count(*) from pedidos_web"
    ;;
  psql)
    shift
    admin_psql "$@"
    ;;
  down)
    "${DC[@]}" stop chrystal-db
    ;;
  *)
    sed -n '2,10p' "$0"
    exit 2
    ;;
esac
