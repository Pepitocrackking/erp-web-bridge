# Biblioteca de UI de la web

Componentes propios en `apps/web/components/ui/`. Se importan desde un solo punto:

```tsx
import { Button, ButtonLink, CartIcon } from "../../components/ui";
```

## Tokens de diseño

Viven en `apps/web/app/globals.css` (bloque `@theme`). Los componentes usan los nombres de
dominio, **no** los colores crudos de Tailwind:

| Token                                 | Para qué                                           |
| ------------------------------------- | -------------------------------------------------- |
| `brand-50` … `brand-900`              | Color de marca (hoy esmeralda): acciones y énfasis |
| `danger-50`, `danger-600` … `-800`    | Acciones destructivas y errores                    |
| `warn-50`, `warn-900`                 | Avisos                                             |
| `ink`, `ink-muted`, `line`            | Texto, texto atenuado y bordes                     |
| `accent-50` … `accent-700`            | Acento cálido: solo para llamar la atención (contador del carrito) |
| `canvas`, `surface`                   | Fondo de la aplicación y de las tarjetas           |

Cambiar la identidad visual es cambiar esas líneas: `bg-brand-700` pasa a otro color en toda la
app. Usa `bg-brand-700`, `text-danger-700`, etc.; evita `bg-emerald-*` o `text-red-*` en código
nuevo.

## Button

```tsx
<Button type="submit" loading={pending} icon={<LoginIcon className="size-4" />}>
  Entrar
</Button>
<Button size="icon" aria-label="Quitar" icon={<DeleteIcon className="size-4" />} />
<ButtonLink href="/carrito" variant="secondary" size="sm">Carrito</ButtonLink>
```

- **`variant`**: `primary` (por defecto), `buy` (cerrar una compra), `secondary` (borde),
  `danger`, `ghost` (aspecto de enlace, para navegación y acciones discretas) y `ghostDanger`
  (destructiva discreta: quitar, vaciar).
- **`size`**: `sm`, `md` (por defecto), `lg` e `icon` (cuadrado, solo icono).
- **`fullWidth`**: ocupa todo el ancho.
- **`icon`**: icono a la izquierda del texto. Es decorativo (`aria-hidden`): el texto del botón
  es su nombre accesible, así que un icono nunca cambia lo que anuncia el lector de pantalla.
- **`loading`**: muestra el indicador, deshabilita el botón y pone `aria-busy`. Úsalo con
  `useActionState`/`useTransition` en lugar de `disabled={pending}`.
- **Solo icono**: `size="icon"` **exige** `aria-label` (si falta, no compila).
- **`type` es `button` por defecto** (a diferencia del `<button>` nativo): un botón dentro de un
  formulario que debe enviarlo lleva `type="submit"` explícito.
- `ButtonLink` es un `next/link` con el mismo aspecto, para navegar; `buttonVariants(...)`
  devuelve las clases si hay que darle el estilo a otro elemento.

## Badge y Skeleton

```tsx
<Badge tone="success">Disponible</Badge>   // neutral (por defecto), success, warning, info, danger
<Skeleton className="h-4 w-24" />          // bloque que pulsa mientras llega el contenido (decorativo)
```

El color nunca es lo único que informa: el texto de la etiqueta dice lo mismo. Con
`prefers-reduced-motion` las animaciones se reducen a nada (regla global en `globals.css`).
La tipografía es la pila del sistema (`--font-sans`): no se descargan fuentes.

## Iconos

`components/ui/icons.tsx` reexporta los iconos de [`lucide-react`](https://lucide.dev) (ISC) con
nombres de dominio: `CartIcon`, `LogoutIcon`, `LoginIcon`, `SearchIcon`, `DollarIcon`, `BuyIcon`,
`AddIcon`, `RemoveIcon`, `DeleteIcon`, `UserIcon`, `AlertIcon`, `CheckIcon`, `SpinnerIcon`.
Para uno nuevo, añade una línea ahí; no importes `lucide-react` directamente en las pantallas.
Tamaño habitual dentro de un botón: `className="size-4"`.

## Tienda (`components/store/`)

Las pantallas que ve el cliente (catálogo del comprador `/catalogo`, tienda pública `/pedir/<slug>`, carrito,
mis pedidos, entrar y crear cuenta) comparten estas piezas:

| Pieza | Qué es |
| --- | --- |
| `StoreHeader` | Cabecera fija: hamburguesa y nombre a la izquierda, buscador al centro, acciones a la derecha. En teléfono el buscador baja a una segunda fila. `nameAs="p"` cuando la pantalla tiene su propio `<h1>` |
| `CategoryDrawer` | La hamburguesa. Abre un panel lateral (`<dialog>` modal nativo) con las categorías y los filtros rápidos; Esc, el fondo y elegir cierran; el foco vuelve a la hamburguesa |
| `LiveSearch` | Buscador que filtra **mientras se escribe** (350 ms tras la última tecla, sin Enter). Conserva los demás filtros y vuelve a la página 1. La lupa y Enter buscan al instante; sin JavaScript es un formulario GET normal |
| `CartButton` | El carrito: un icono de color con el número de productos y **sin la palabra** a la vista (el nombre accesible sí: «Carrito, 2 productos») |
| `AccountMenu` | Menú de la cuenta (esquina superior derecha): enlaces, cambiar de empresa y «Salir» |
| `FilterChip`, `EmptyState`, `Pagination`, `ProductImage`, `StockBadge`, `QuantityStepper`, `AuthShell` | Etiqueta de filtro activo, estado sin resultados, páginas, imagen con respaldo, existencias, cantidad con − y +, marco de entrar y crear cuenta |

**Portada de tiendas (`/`, Fase 25).** La página de entrada de la plataforma lista las tiendas que aceptan pedidos sin
cuenta (`GET /v1/public/stores`: solo `slug`, `name` y `product_count`). El cliente natural elige una y pide sin ver el
login; el mayorista tiene «Iniciar sesión» arriba a la derecha (y «Mi catálogo» si ya entró).

| Pieza | Qué es |
| --- | --- |
| `StoreCard` | Tarjeta de una tienda, toda ella un enlace a `/pedir/<slug>`. Al pasar el ratón o enfocarla: sube, una franja verde recorre el borde, el icono crece y gira y la flecha se adelanta. Con «reducir movimiento» no se desplaza (Tailwind 4 mueve con la propiedad `translate`, no con `transform`) |
| `StoreDirectory` | La lista; con 7 tiendas o más trae un buscador que filtra mientras se escribe (sin tildes ni mayúsculas) |
| `LoginLink` | «Iniciar sesión» de la esquina superior derecha de la tienda pública; en teléfono, solo el icono con su nombre accesible |

El icono de cada tienda es su inicial sobre un degradado verde que sale del `slug` (`lib/store-theme.ts`): no hay logos en la
base. La tienda pública lleva «← Todas las tiendas» para volver a la portada.

`app/buyer-header.tsx` arma la cabecera de la persona con sesión (carrito solo para compradores, enlaces según su rol).

- **Un componente no cruza de servidor a cliente.** Las páginas son de servidor: a un componente de cliente solo se le
  pasan datos serializables. Por eso `AccountMenu` recibe el icono por nombre (`icon: "orders"`), no el componente.
- **Los textos son contrato de las pruebas:** «← Anterior», «Siguiente →», «Página N de M», «No hay productos que
  coincidan con la búsqueda.» y los `data-testid` (`rate`, `result-count`, `price-usd`, `cart-count`…).
- **Buscar en las pruebas E2E:** usa `searchProducts(page, texto)` de `e2e/helpers.ts`: espera a que `?q=` llegue a la
  dirección, porque ya no se recarga la página. Las categorías están en el panel: `openCategories(page)`; «Salir» y los
  enlaces de la cuenta, en el menú: `signOut(page)` y `openAccountMenu(page)`.

## Alertas y avisos

Tres piezas, cada una para un caso:

| Pieza | Úsala para | Se queda en pantalla |
| --- | --- | --- |
| `<Alert tone="error">` (también `warning`, `success`, `info`) | Mensajes que el usuario debe poder releer: errores de un formulario, resultado de una acción de servidor, avisos del carrito | Sí |
| `notify.success("texto")` (también `error`, `warning`, `info`; sonner) | Confirmaciones breves de algo que acaba de pasar: «Agregado al carrito», «Pedido recibido» | No: desaparece en 4 s (los errores, en 8 s) |
| `const ask = useConfirm()` | Preguntar antes de una acción destructiva: `if (await ask({ title, message, tone: "danger" })) …` | Hasta que responda |

- **`Alert`** pone `role="alert"` en errores y avisos (el lector de pantalla los interrumpe) y
  `role="status"` en éxito e información. El icono es decorativo: el texto debe bastar solo. Para
  un error de formulario, dale un `id` y ponlo en el `aria-describedby` de los campos.
- **`notify`** solo se llama desde código de cliente (manejadores, efectos). Para un mensaje que
  llega por `?ok=`/`?error=` desde una página de servidor, usa `Alert`.
- **`useConfirm`** abre un `<dialog>` modal nativo: el resto de la página queda inerte, el foco no
  se escapa, Esc y el clic en el fondo cancelan, y al cerrar el foco vuelve al botón que lo abrió. En
  `tone: "danger"` el foco empieza en «Cancelar». Llama `ask` a lo que devuelve `useConfirm()`: la
  guarda de pruebas prohíbe cualquier `confirm(` suelto.
- **Nunca** `alert()`, `confirm()` ni `prompt()` del navegador: `test/no-native-dialogs.spec.tsx`
  revisa todo `app/`, `components/` y `lib/` y falla si aparece uno.
- `UiProvider` (en `app/layout.tsx`) monta el contenedor de avisos y el diálogo; `useConfirm` fuera
  de él lanza un error claro.

## Qué falta (otras tareas de la Fase 17)

Los botones sueltos de `admin/precios`, `admin/notificaciones`, `admin/solicitudes` y
`cuenta/notificaciones` siguen siendo `<button>` con clases propias (sus mensajes ya usan `Alert`);
se migrarán al tocarlas.

## Mis pedidos y selector de empresa

- **`/pedidos`** (solo compradores; el personal va a `/admin`, sin sesión a `/login`): historial paginado
  (20 por página) con referencia (el número del ERP si ya existe y, si no, los 8 primeros del id),
  fecha en hora de Caracas, estado, total en USD y en Bs **con la tasa que regía al pedir** y las
  líneas con el nombre del producto. Los estados están escritos para el comprador
  (`customerOrderStatus` en `lib/orders-history.ts`: Recibido, En revisión, Aprobado, Rechazado,
  Anulado, Con problemas); el motivo técnico de un error **no** se muestra, es del personal.
- **Selector de empresa** (`app/org-switcher.tsx`): aparece en la cabecera del catálogo, el carrito,
  `/pedidos` y el panel solo si el usuario pertenece a más de una. La elegida se guarda en la
  cookie `erpwb_org` (httpOnly) y **nunca se obedece sin comprobarla** contra sus membresías
  (`pickMembership`): una cookie ajena se ignora. `fetchMembership` ya la tiene en cuenta, así que
  todas las pantallas trabajan con la empresa elegida. Salir borra la cookie.
- **Carrito por empresa:** `cartScope(userId, orgId)` da la clave del carrito; quien compra a dos
  proveedores no mezcla productos.
