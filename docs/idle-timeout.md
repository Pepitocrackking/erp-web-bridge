# Cierre de sesión por inactividad

Tras **5 minutos sin actividad** la web cierra la sesión del navegador, limpia la caché privada de
la PWA y lleva a `/login?motivo=inactividad`, donde una alerta lo explica. Vale para compradores y
personal, en todas las pantallas con sesión (`/catalogo`, `/carrito`, `/acceso`, `/admin`, `/cuenta`).

## Configuración

`NEXT_PUBLIC_IDLE_TIMEOUT_MINUTES` (opcional, por defecto `5`; se ajusta al rango de 1 a 1440 y un
valor que no sea un número se ignora). Es una variable `NEXT_PUBLIC_*`: se incrusta al compilar, así
que hay que definirla **antes** de desplegar (en Vercel, `scripts/vercel-env.mjs`; en Docker, como
argumento de compilación). El servidor (el proxy) lee el mismo valor.

## Cómo funciona

| Pieza | Qué hace |
| --- | --- |
| `lib/idle.ts` | Lógica pura: límite, fases (`active`, `warning`, `expired`), veredicto de la cookie, cuenta regresiva. Sin DOM ni Next. |
| `app/idle-guard.tsx` | Temporizador del navegador, montado en el layout. Solo corre en rutas con sesión. |
| `proxy.ts` | Rechaza en el servidor una sesión cuya cookie de actividad ya venció. |
| `lib/idle-cookie.ts` | Fija la cookie al entrar y la borra al salir (acciones de servidor). |
| `signOutForInactivity` (`app/login/actions.ts`) | Cierra la sesión de este navegador (`scope: "local"`: no toca las sesiones del usuario en otros equipos). |

- **Actividad:** ratón, teclado, toque, scroll y rueda. Se anota como mucho una vez por segundo.
- **Varias pestañas:** la hora de la última actividad vive en `localStorage` (`erpwb:last-activity`),
  así que la actividad de **cualquier** pestaña mantiene viva la sesión de todas.
- **Pestañas en segundo plano:** el navegador frena sus temporizadores, por eso no se cuenta con un
  `setTimeout`: cada segundo (y al volver a la pestaña) se compara la hora de ahora con la de la
  última actividad. Una pestaña dormida 47 minutos cierra al despertar.
- **Aviso:** a los 4:30 aparece un diálogo («¿Sigues ahí?») con cuenta regresiva y «Seguir
  conectado» (o Esc). Con el aviso abierto, mover el ratón no cuenta: hay que decidir. La actividad
  en otra pestaña sí lo retira.
- **Cookie de actividad `erpwb_activity`:** hora en milisegundos, sin `httpOnly` (la renueva el
  navegador), `SameSite=Lax`, 30 días. Se renueva como mucho **una vez por minuto**.
- **Servidor:** en una ruta protegida, si la cookie tiene más de 5 minutos, el proxy cierra la
  sesión de Supabase y redirige al login con el motivo. Cubre a quien cierra el navegador y vuelve
  después (el temporizador del navegador ya no existía). Sin cookie (sesión anterior a esta función)
  empieza a contar desde ese momento. Las peticiones que no son del usuario (prefetch, refrescos de
  Realtime) **no** renuevan la cookie.
- **Entrar de nuevo:** `signIn`, `signInDemo` y el registro fijan una cookie nueva, para que la hora
  vieja de una sesión anterior no cierre la nueva; salir la borra.

## Qué no es

La cookie es una marca de hora, no un permiso. Quien la altere solo alarga **su propia** sesión, que
de todos modos vence con el token de Supabase. El objetivo es el equipo olvidado o compartido, no
un usuario que quiera engañarse a sí mismo.

## Pruebas

- `test/idle.spec.tsx`: la lógica (fases, límites, cookie, cuenta regresiva).
- `test/idle-guard.spec.tsx`: el componente con reloj simulado de jest (aviso, cierre, actividad de otra
  pestaña, pestaña dormida, latido de la cookie, «Seguir conectado», Esc, fallo de red).
- `e2e/idle.spec.ts`: navegador real. El lado del cliente con `page.clock` de Playwright; el del
  servidor con una cookie vencida.
