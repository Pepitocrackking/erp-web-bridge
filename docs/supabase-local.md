# Supabase local

Base de datos de la nube (PostgreSQL + Auth + Realtime) levantada en local con el CLI de Supabase sobre Docker. El CLI es una devDependency de la raíz (`supabase`), así que un clon limpio solo necesita `pnpm install`.

## Comandos (desde la raíz)

| Comando           | Qué hace                                                                |
| ----------------- | ----------------------------------------------------------------------- |
| `pnpm db:start`   | Levanta la pila (la primera vez descarga imágenes: unos 4 minutos).     |
| `pnpm db:reset`   | Recrea la base, aplica `supabase/migrations/*` y luego `supabase/seed.sql`. |
| `pnpm db:status`  | Muestra URLs y claves locales.                                          |
| `pnpm db:stop`    | Detiene los contenedores.                                               |

## Puertos

- API: 54321, Postgres: 54322, Studio: 54323, Mailpit: 54324.
- El sandbox de Saint usa el 14330: no hay choque.
- Conexión directa de administrador: `postgresql://postgres:postgres@127.0.0.1:54322/postgres` (migraciones, pruebas de RLS y preparación de datos de las pruebas).
- La API conecta como `erp_api` (`postgresql://erp_api:erp_api_local_dev@127.0.0.1:54322/postgres`): un rol de mínimos privilegios que crea la migración `..0900`; su contraseña local la pone `seed.sql` (y `apps/api/test/global-setup.ts` en el CI, que no siembra). Si la API falla con `password authentication failed for user "erp_api"`, ejecuta `pnpm db:reset`.

## Layout

- `supabase/config.jsonc`: configuración del CLI (formato nuevo `.jsonc`).
- `supabase/migrations/<timestamp>_<nombre>.sql`: esquema y RLS, SQL plano.
- `supabase/seed.sql`: datos de desarrollo, re-aplicables sin duplicar.

## Pruebas de RLS

`pnpm test:db` (con la pila levantada) ejecuta `supabase/tests/rls.test.mjs` con `node:test` y `pg`. Crea dos organizaciones con usuarios de cada rol (owner, admin, staff, customer) dentro de una transacción que siempre se revierte, así que se puede repetir sin ensuciar la base. Las consultas corren con el rol Postgres `authenticated` (o `anon`) y los claims JWT en `request.jwt.claims`, igual que PostgREST; nunca con `service_role`, que se salta RLS. Variable opcional: `SUPABASE_DB_URL`.

Cubre lecturas y escrituras cruzadas entre tenants, `anon`, límites por rol, escalada en `org_members`, claves foráneas compuestas, `api_key_hash` ilegible y tasa de cambio inmutable.

## Notas del esquema

- `select *` sobre `organizations` falla para usuarios: `api_key_hash` no es legible (permiso por columna). Hay que listar columnas.
- Los pedidos (`web_orders`) los crea solo la API con `service_role`, tras validar el límite de crédito. Los usuarios solo pueden anular pedidos pendientes o con error.
- Las tablas nuevas en `public` no se exponen por defecto a `anon`/`authenticated`: cada migración debe conceder lo que necesite y activar RLS.

## Seed de desarrollo

`supabase/seed.sql` se aplica solo tras `pnpm db:reset` y crea dos organizaciones: **Distribuidora Demo** (`demo-saint`, 30 productos, 3 listas de precio, 5 clientes, pedidos y bitácora) y **Comercial Beta** (`demo-mock`, 15 productos, 2 clientes). Es re-aplicable sin duplicar (ids fijos y `ON CONFLICT DO NOTHING`):

```bash
docker exec -i supabase_db_erp-web-bridge psql -U postgres < supabase/seed.sql
```

Claves de agente de desarrollo (solo se guarda el hash SHA-256): `erp_dev_demo_saint_key` y `erp_dev_demo_mock_key`. Usuarios (contraseña `demo1234`): `admin@demo-saint.test` (owner), `staff@demo-saint.test`, `cliente@demo-saint.test` (customer del cliente C00001) y `admin@demo-mock.test` (owner de B). Son datos ficticios solo para local: nunca se cargan en un entorno real.
