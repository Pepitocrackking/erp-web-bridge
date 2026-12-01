# Despliegue a producción

> **Dos formas de desplegar.** Esta guía es la de **contenedores** (un VPS, Fly.io, Railway, Render, Cloud Run). La de **Vercel + Supabase**, probada de verdad, está en [deploy-vercel.md](deploy-vercel.md): la API corre como función y los temporizadores pasan a `pg_cron`. Para el rate limiting con varias instancias de contenedor, define `RATE_LIMIT_STORE=postgres`.

La web y la API se despliegan como contenedores (`apps/web/Dockerfile` y `apps/api/Dockerfile`) y Supabase (PostgreSQL, Auth y Realtime) es un **proyecto en la nube**. El agente sigue corriendo dentro de la red del comercio y solo necesita llegar a la API por HTTPS.

```
comercio:  erp-agent ──HTTPS──▶  API (contenedor)  ──▶  Supabase (nube)  ◀── navegador ── Web (contenedor)
```

> **Qué está probado y qué no.** Las imágenes, el `docker-compose.prod.yml` y la configuración se probaron en local contra la pila de Supabase de desarrollo (ver «Verificación» al final). **El proyecto de Supabase en la nube (plan Free) sí se probó de verdad el 2026-11-30**: ver «Verificado contra Supabase en la nube» al final. **Lo que sigue sin probarse es el destino de los contenedores** (un VPS o servicio con HTTPS): la API y la web se corrieron en local apuntando a la nube.

## Rol de base de datos de la API (mínimos privilegios)

La API **no** conecta como `postgres` (dueño de todo): usa `erp_api`, que la migración `20261201000900_api_role.sql` crea **sin contraseña** (no puede entrar). Solo puede leer y escribir las tablas que usa, sin `DELETE` ni `TRUNCATE`; en `organizations` solo actualiza columnas de estado; no toca `auth`, `vault` ni `cron`, ni crea ni borra objetos. Una tabla nueva no es visible para la API hasta que una migración se lo conceda (una prueba lo vigila: `supabase/tests/api-role.test.mjs`).

Puesta en marcha (una vez por proyecto; los secretos no se muestran):

```
node scripts/run-with-secrets.mjs -- node scripts/setup-api-role.mjs
node scripts/run-with-secrets.mjs -- node scripts/vercel-env.mjs --project erp-web-bridge-api --secret-as DATABASE_URL=API_DATABASE_URL
# y redesplegar la API
```

El primer comando pone una contraseña aleatoria a `erp_api`, guarda la cadena como `API_DATABASE_URL` en `~/.erp-bridge/secrets.env` y comprueba que no puede crear tablas ni leer usuarios. La cadena de **administrador** (`DATABASE_URL` en `secrets.env`) queda para las migraciones y los scripts. `--rotate` cambia la contraseña. Para volver atrás: cargar la cadena de administrador como `DATABASE_URL` de la API.

## 1. Proyecto de Supabase

1. Crea un proyecto en [supabase.com](https://supabase.com) (región cercana a tus usuarios) y anota la **referencia** (`<ref>`).
2. Aplica las migraciones **sin** el seed (el seed crea usuarios demo con contraseña conocida y organizaciones de prueba: jamás en producción):

   ```bash
   pnpm exec supabase login
   pnpm exec supabase link --project-ref <ref>
   pnpm exec supabase db push        # aplica supabase/migrations/*.sql
   ```

   Las migraciones ya incluyen RLS, las funciones y la publicación de Realtime (`supabase_realtime`: `sync_logs`, `web_orders`, `exchange_rates`, `products`).
3. **Auth → URL Configuration:** `Site URL` = la URL pública de la web (p. ej. `https://catalogo.tudominio.com`) y esa misma en `Redirect URLs`. **Auth → Providers → Email:** decide si exiges confirmar el correo (requiere SMTP propio en producción) y si el registro está abierto (`enable_signup`).
4. Reúne los datos (Settings → API y Database):

   | Dato | Va en |
   |---|---|
   | URL del proyecto `https://<ref>.supabase.co` | `NEXT_PUBLIC_SUPABASE_URL` |
   | Clave **anon** (pública) | `NEXT_PUBLIC_SUPABASE_ANON_KEY` |
   | JWT Secret | `SUPABASE_JWT_SECRET` |
   | `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` | `SUPABASE_JWKS_URL` |
   | `https://<ref>.supabase.co/auth/v1` | `SUPABASE_JWT_ISSUER` |
   | Cadena de conexión del *connection pooler* (con la contraseña de la base) | `DATABASE_URL` |

   **Nunca** pongas la clave `service_role` en la web ni en ningún `NEXT_PUBLIC_*`. La API conecta por `DATABASE_URL` con el rol `erp_api` (no como `postgres`) y no necesita la `service_role`. Ver «Rol de base de datos de la API» abajo.

   **TLS con el pooler (comprobado):** una `DATABASE_URL` sin `sslmode` conecta, pero el tramo de la API hasta Supabase va **sin cifrar**. Con `?sslmode=require` Node falla con `SELF_SIGNED_CERT_IN_CHAIN`, porque el pooler usa la CA privada de Supabase. Solución: descarga la raíz **Supabase Root 2021 CA** (Database → Settings → SSL Configuration; también viene en la cadena que sirve el pooler: `openssl s_client -starttls postgres -connect <host-del-pooler>:6543 -showcerts`, tercer certificado, vence en 2031), guárdala y pásala con `NODE_EXTRA_CA_CERTS=/ruta/supabase-ca.crt` (en el contenedor, como volumen de solo lectura) y añade `?sslmode=require` a la URL. El pooler en modo *transaction* (puerto 6543) es compatible: la API ejecuta todo dentro de transacciones. Los proyectos Free dan la conexión directa solo por IPv6: usa el pooler.

## 2. Configuración

```bash
cp .env.production.example .env.production      # completa con los datos de arriba
```

`.env.production` **no se versiona**. Valores a revisar: `TRUST_PROXY=1` si hay un balanceador o proxy delante (para que el rate limit use la IP real del cliente), `DOCS_ENABLED=false` si no quieres publicar `/docs`, y **`DEMO_MODE=false`** (con `true` se habilita el acceso demo con claves de desarrollo). Variables opcionales de aviso por webhook: [agent-alerts.md](agent-alerts.md). Para los avisos por WhatsApp (`WHATSAPP_PHONE_NUMBER_ID` y `WHATSAPP_ACCESS_TOKEN`, secretos) y la tasa BCV, ver [whatsapp.md](whatsapp.md) y [bcv-rate.md](bcv-rate.md): el compose ya las pasa a la API.

## 3. Levantar API y web

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
docker compose -f docker-compose.prod.yml ps        # api y web deben quedar «healthy»
curl http://localhost:3001/health                   # {"status":"ok"}
```

- Cada servicio recibe **solo** las variables que usa; la web llega a la API por la red interna del compose (`http://api:3001`), sin CORS.
- Los contenedores corren como usuario sin privilegios, sin capacidades de Linux (`cap_drop: ALL`) y la API con sistema de archivos de solo lectura.
- Las variables `NEXT_PUBLIC_*` se **incrustan al compilar la web**: una imagen por entorno; si las cambias, reconstruye (`--build`).
- Pon un proxy con HTTPS delante (Caddy, nginx, el balanceador de tu nube). Dos hostnames típicos: `catalogo.tudominio.com` → web (3100) y `api.tudominio.com` → API (3001). **La API debe ser accesible desde los agentes** de los comercios; la web solo desde los navegadores.

Otros destinos funcionan igual con las mismas imágenes (Fly.io, Railway, Render, Cloud Run, un VPS): `docker build -f apps/api/Dockerfile -t api .` y `docker build -f apps/web/Dockerfile -t web --build-arg NEXT_PUBLIC_SUPABASE_URL=... --build-arg NEXT_PUBLIC_SUPABASE_ANON_KEY=... .` (el contexto de build es la raíz del repo).

## 4. Primer cliente

Las organizaciones se crean por SQL (SQL Editor de Supabase). La clave del agente se guarda **solo como hash SHA-256**; la clave en claro la ve únicamente quien la genera:

```bash
openssl rand -hex 32          # genera una clave larga; usa «erp_» + ese valor
```

```sql
insert into public.organizations (name, slug, erp_type, api_key_hash)
values ('Mi Cliente C.A.', 'mi-cliente', 'saint',
        encode(extensions.digest('erp_<la clave generada>', 'sha256'), 'hex'));
```

1. Crea el usuario administrador (Auth → Users → *Add user*) y hazlo dueño:

   ```sql
   insert into public.org_members (org_id, user_id, role)
   select o.id, '<uuid del usuario>', 'owner' from public.organizations o where o.slug = 'mi-cliente';
   ```
2. Entra al panel (`/admin`) y fija la **tasa de cambio** inicial.
3. En el equipo del ERP, instala el agente como servicio ([README del agente](../packages/erp-agent/README.md)): `api.url` = la URL pública de la API (https), `api.api_key` = la clave en claro, y el login restringido `erp_agent` para el ERP. En unos segundos el panel muestra «Conectado» y empieza la sincronización.
4. Los compradores se registran en `/registro`, piden acceso y tú lo apruebas en `/admin/solicitudes`.

## 5. Después del despliegue

- [ ] `curl https://api.tudominio.com/health` responde `{"status":"ok"}`.
- [ ] `/login` **no** muestra «Entrar como Administrador Demo».
- [ ] `https://api.tudominio.com/docs` responde 404 si pusiste `DOCS_ENABLED=false`.
- [ ] Un agente real aparece «Conectado» en el panel y la primera sincronización llena el catálogo.
- [ ] Rotación de claves: `node scripts/agent-key.mjs rotate --org <slug> --out clave.txt` (la anterior sigue valiendo un plazo, así el agente no se corta). Guía completa en [secrets.md](secrets.md#rotar-claves-y-tokens-fase-205).
- [ ] Copias de seguridad de la base: activa las de Supabase (backups diarios; Point-in-Time Recovery en planes de pago).

## Verificación realizada en local

Todo lo anterior salvo los pasos de la nube se probó con contenedores reales contra la pila de desarrollo (`pnpm db:start`): construcción de las dos imágenes, `docker compose up`, estado *healthy*, usuario sin privilegios, sistema de archivos de solo lectura, la web sin `DEMO_MODE`, y la suite E2E de Playwright (acceso, catálogo, panel, alertas, carrito y pedidos) contra la API y la web **dentro de los contenedores**. Salidas completas en [evidence/phase-8.md](evidence/phase-8.md).

## Verificado contra Supabase en la nube (2026-11-30, plan Free)

Proyecto real (`us-east-2`, PostgreSQL 17), con la API y la web **corriendo en local** apuntando a él:

| Comprobación | Resultado |
|---|---|
| `supabase link` y `supabase db push` (sin seed) con el token personal y la contraseña de la base | Las 15 migraciones aplicadas; 17 tablas en `public`, **0 sin RLS**; Realtime con `exchange_rates, notification_outbox, products, sync_logs, web_orders`; triggers de avisos y `retry_notification` |
| `pnpm test:db` contra la nube (`SUPABASE_DB_URL` = pooler; transacciones que se revierten) | **88 de 88** pasan |
| Auth | Firma **ES256** (JWKS con una clave); el login con correo y contraseña devuelve un token que la API verifica |
| Lectura con RLS | El administrador ve solo su organización; `anon` sin sesión recibe 401 |
| API local → nube | Fijar la tasa manual, crear un pedido (12 × 1,75 = 21 USD con la tasa fijada) y `GET .../notifications/status` funcionan |
| Conexión con TLS verificado | Funciona con `sslmode=require` y la raíz de Supabase (ver arriba) |

Cosas que descubrió la prueba:

- **No hace falta el panel para casi nada.** Con el token personal (Account → Access Tokens) la API de gestión (`api.supabase.com`) permite listar y crear proyectos, **cambiar la contraseña de la base** (`PATCH /v1/projects/<ref>/database/password`; por SQL no se puede: *Only superusers can alter privileged roles*), leer las claves (`GET /api-keys?reveal=true`), ejecutar SQL (`POST /database/query`) y cambiar la configuración de Auth (`PATCH /config/auth`).
- **El token personal solo se genera en el panel** (y el panel exige tener un proyecto o una organización creados).
- **El proyecto Free no entrega el JWT secret legado** y firma con ES256: la API verifica con `SUPABASE_JWKS_URL`. Aun así hay que definir `SUPABASE_JWT_SECRET` con un valor aleatorio propio: el valor por defecto de la API es público y, si se dejara, permitiría falsificar tokens HS256.
- **Para pruebas**: `mailer_autoconfirm = true` y `site_url`/`uri_allow_list` hacia `localhost` (el correo integrado del plan Free está muy limitado). En producción, SMTP propio y confirmación activada.
- **Cómo manejar los secretos** sin pasarlos por un chat: [secrets.md](secrets.md).
