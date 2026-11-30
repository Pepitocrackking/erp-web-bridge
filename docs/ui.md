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

## Iconos

`components/ui/icons.tsx` reexporta los iconos de [`lucide-react`](https://lucide.dev) (ISC) con
nombres de dominio: `CartIcon`, `LogoutIcon`, `LoginIcon`, `SearchIcon`, `DollarIcon`, `BuyIcon`,
`AddIcon`, `RemoveIcon`, `DeleteIcon`, `UserIcon`, `AlertIcon`, `CheckIcon`, `SpinnerIcon`.
Para uno nuevo, añade una línea ahí; no importes `lucide-react` directamente en las pantallas.
Tamaño habitual dentro de un botón: `className="size-4"`.

## Qué falta (otras tareas de la Fase 17)

Las alertas y los avisos (`sonner` y el diálogo propio) llegan con la tarea 17.4; los botones
sueltos de las pantallas secundarias del panel (precios, notificaciones, simulador) se irán
migrando al tocarlas.
