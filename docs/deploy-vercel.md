# Despliegue en Vercel + Supabase

La web y la API corren en **Vercel** (dos proyectos del mismo monorepo) y Supabase (PostgreSQL, Auth y Realtime) es un proyecto en la nube. El agente sigue dentro de la red del comercio y solo necesita llegar a la API por HTTPS.

```
comercio:  erp-agent ──HTTPS──▶  API (función de Vercel)  ──▶  Supabase  ◀── navegador ── Web (Vercel)
                                       ▲                          │
                                       └── pg_cron + pg_net ◀─────┘   (los temporizadores viven en la base)
```

> **Estado (2026-11-30):** probado de verdad con el plan **Hobby** de Vercel y el plan **Free** de Supabase. API: https://erp-web-bridge-api.vercel.app. Web: https://erp-web-bridge-web.vercel.app. Para el despliegue con contenedores (un VPS, Fly, Render...) ver [deploy.md](deploy.md); las dos formas conviven y comparten el código.

## Por qué la API cabe en una función

La API (NestJS) se compila con `tsc` y `apps/api/api/index.js` exporta el manejador de `apps/api/src/serverless.ts`: crea la aplicación una sola vez por instancia y la reutiliza entre peticiones. Medido: función de **1,94 MB**, compilación de 18 s, primera petición tras desplegar ~0,4 s, primera consulta a la base ~0,9 s y ~0,2 s con la instancia caliente. `node dist/main.js` (Docker y local) sigue funcionando igual.

Lo que NO funciona en una función sin servidor, y cómo se resolvió:

| Problema | Solución |
|---|---|
| 3 temporizadores con `setInterval` (tasa BCV, aviso por webhook, avisos de WhatsApp) | Endpoints internos `POST /v1/internal/tick/{rate\|alerts\|notifications}` con secreto; los dispara **`pg_cron` + `pg_net`** de Supabase (cada minuto; los avisos cada 10 s). Con `*_SCHEDULER=false` en Vercel. |
| Rate limiting en memoria (cada instancia lleva su contador) | `RATE_LIMIT_STORE=postgres`: contador atómico en `private.rate_limit_hits`, compartido por todas las instancias. |
| Un pool de conexiones por instancia | `DATABASE_POOL_MAX=2` contra el pooler de Supabase (puerto 6543, modo transacción). |
| TLS del pooler con la CA privada de Supabase (`NODE_EXTRA_CA_CERTS` exige una ruta absoluta y se lee al arrancar el proceso) | `DATABASE_CA_FILE=certs/supabase-root-2021-ca.crt`: el certificado raíz (público) va en el repositorio y la verificación nunca se desactiva. Una ruta relativa se busca desde el directorio de trabajo y desde `apps/api`. La CA vence el **2031-04-26**. |

## Paso a paso

Necesitas una cuenta de Vercel, un proyecto de Supabase con las migraciones aplicadas (ver [deploy.md](deploy.md), sección 1) y los secretos en `~/.erp-bridge/secrets.env` (ver [secrets.md](secrets.md)). Todo se hace con `node scripts/run-with-secrets.mjs -- <comando>`, que no imprime los valores.

1. **Token de Vercel.** vercel.com/account/tokens → crear → `VERCEL_TOKEN=...` en `secrets.env` (lo escribes tú; no se pega en ningún chat).
2. **Migraciones en la nube.** Incluyen `20261130000100_internal_tick_cron.sql` (`pg_cron`, `pg_net` y la función que llama a la API) y `20261130000200_rate_limits.sql`. Sin el seed.
3. **Variables de la API** (`scripts/vercel-env.mjs`; los secretos quedan como `sensitive`, que Vercel no vuelve a mostrar):

   | Variable | Valor | Tipo |
   |---|---|---|
   | `DATABASE_URL` | cadena del pooler (6543) con `sslmode=require` | secreto |
   | `SUPABASE_JWT_SECRET` | aleatorio propio (el valor por defecto de Supabase es público) | secreto |
   | `SUPABASE_JWKS_URL`, `SUPABASE_JWT_ISSUER` | `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json` y `.../auth/v1` | |
   | `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN` | los de Meta | el token, secreto |
   | `INTERNAL_TICK_SECRET` | 64 caracteres aleatorios (lo crea `setup-tick.mjs`) | secreto |
   | `DATABASE_CA_FILE` | `certs/supabase-root-2021-ca.crt` | |
   | `DATABASE_POOL_MAX` | `2` | |
   | `RATE_LIMIT_STORE` | `postgres` | |
   | `BCV_SCHEDULER`, `WHATSAPP_SCHEDULER` | `false` (los dispara `pg_cron`) | |
   | `TRUST_PROXY` | `1` (la IP real del cliente viene de Vercel) | |
   | `DOCS_ENABLED` | `false` | |

4. **Desplegar la API:**

   ```bash
   node scripts/run-with-secrets.mjs -- node scripts/vercel-deploy.mjs --project erp-web-bridge-api --root apps/api
   ```

   Crea el proyecto si falta (Root Directory `apps/api`, Node 24) y **desactiva la protección de despliegues de Vercel**: la API ya se autentica sola (JWT y clave de agente), y con esa protección los navegadores y los agentes recibirían un 401.
5. **Conectar el planificador:** `node scripts/run-with-secrets.mjs -- node scripts/setup-tick.mjs` genera `INTERNAL_TICK_SECRET` (si falta), lo sube a Vercel y guarda en Supabase Vault `internal_tick_secret` y `internal_api_url`. **Redespliega la API** después (las variables de Vercel solo aplican a despliegues nuevos). Hasta que el secreto exista en los dos lados, `pg_cron` no hace nada (la función sale sin llamar) y los endpoints internos dan 404.
6. **Variables de la web** (se incrustan al compilar: cárgalas **antes** de desplegar):

   ```bash
   node scripts/run-with-secrets.mjs -- node scripts/vercel-env.mjs --project erp-web-bridge-web \
     --public NEXT_PUBLIC_SUPABASE_URL --public NEXT_PUBLIC_SUPABASE_ANON_KEY \
     API_URL=https://erp-web-bridge-api.vercel.app DEMO_MODE=false
   ```

   `NEXT_PUBLIC_SUPABASE_ANON_KEY` es la clave **anon** (pública). Nunca la `service_role`. `DEMO_MODE` debe ser `false` en producción.
7. **Desplegar la web:** `node scripts/run-with-secrets.mjs -- node scripts/vercel-deploy.mjs --project erp-web-bridge-web --root apps/web --framework nextjs`.
8. **Supabase Auth → URL Configuration:** `site_url` = la URL de la web y su `/**` en `uri_allow_list` (por el panel o por `PATCH https://api.supabase.com/v1/projects/<ref>/config/auth`; la API de gestión tarda unos segundos en reflejarlo). Si cambias de dominio, repítelo.
9. **Comprobar:**

   ```bash
   node scripts/run-with-secrets.mjs -- node scripts/smoke-deployed.mjs            # 16 pasos, código 1 si falla alguno
   cd apps/web && node ../../scripts/run-with-secrets.mjs -- cmd /c pnpm exec playwright test -c playwright.deployed.config.ts   # navegador, teléfono emulado
   ```

   El agente de cada comercio solo cambia `api.url` en su `agent.yaml` a la URL pública de la API.

## Operación

- **Registros de la función:** `vercel logs --deployment <id> --scope <equipo>` (con el token en el entorno).
- **Qué hace el planificador:** `select jobname, schedule, active from cron.job;` y `select * from cron.job_run_details order by start_time desc limit 20;`. Las respuestas de la API: `select status_code, count(*) from net._http_response group by 1;` (200 = bien; un 404 sostenido significa que falta o no coincide el secreto).
- **Rotar el secreto de los temporizadores:** borra la línea `INTERNAL_TICK_SECRET` de `secrets.env`, vuelve a correr `setup-tick.mjs` y redespliega la API.
- **Rate limiting:** si la base falla, deja pasar la petición y avisa una vez por minuto en el registro (frena abusos; no debe convertir una caída en un corte total). Las filas vencidas las borra `pg_cron` cada 5 minutos.
- **Cambiar variables:** `vercel-env.mjs` y redesplegar. Las de la web (`NEXT_PUBLIC_*`) exigen compilar de nuevo.

## Límites del plan gratis y qué falta para vender

- **Vercel Hobby es solo para uso personal y no comercial.** Para un cliente que paga hace falta el plan **Pro** (por equipo). Con funciones de Fluid compute, el Hobby permite hasta 300 s por petición; la API usa 30 s como máximo (`maxDuration`).
- **Supabase Free** pausa el proyecto tras una semana sin actividad (el workflow `.github/workflows/keepalive.yml` lo evita con una consulta cada 3 días, con los secretos `SUPABASE_URL` y `SUPABASE_ANON_KEY` del repositorio; si algún día falla, el proyecto se pausó: «Restore project» en el panel; y GitHub desactiva los workflows programados tras ~60 días sin actividad en el repositorio), y no incluye copias de seguridad diarias descargables ni SLA. Los trabajos de `pg_cron` corren dentro de la base, pero **no se ha comprobado** si cuentan como actividad para evitar la pausa: para un cliente real, usa el plan Pro.
- **WhatsApp:** el número de prueba de Meta solo envía a destinatarios verificados y con plantillas aprobadas; producción exige la verificación del negocio (Fase 19).
- **Correo de Auth:** en el entorno de pruebas está `mailer_autoconfirm=true`. Para producción real hay que configurar un SMTP propio y exigir la confirmación.
- La región de la función (iad1, EE. UU. este) está junto a la base (us-east-2): cambiar una sin la otra añade latencia a cada consulta.

## Volver a Docker

Nada del código es exclusivo de Vercel. Para volver a un contenedor: no definas `RATE_LIMIT_STORE` (o déjalo en `memory`) si hay una sola instancia, deja los `*_SCHEDULER` en su valor por defecto (la API vuelve a usar sus temporizadores) y sigue [deploy.md](deploy.md). Si dejas `pg_cron` activo y los temporizadores a la vez no pasa nada malo: cada pasada reclama sus filas de forma atómica, así que no se duplica trabajo ni avisos; para dejar solo uno, `select cron.unschedule('erp-tick-rate')` (y `erp-tick-alerts`, `erp-tick-notifications`).

## Aplicar migraciones a la nube

`node scripts/run-with-secrets.mjs -- node scripts/db-migrate.mjs` lista las migraciones de `supabase/migrations` que aún no están
en `supabase_migrations.schema_migrations`; con `--apply` las aplica en orden, cada una en su transacción y registrándola. Usa
`DATABASE_URL` (la cadena de ADMINISTRADOR) y `NODE_EXTRA_CA_CERTS` de `secrets.env`; nunca imprime la conexión. Aplica las
migraciones **antes** de desplegar el código que las usa.
