import { act, fireEvent, render, screen } from "@testing-library/react";

const replace = jest.fn();
let mockPath = "/catalogo";
let mockQuery = "";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  usePathname: () => mockPath,
  useSearchParams: () => new URLSearchParams(mockQuery),
}));

import {
  AccountMenu,
  CartButton,
  CategoryDrawer,
  FilterChip,
  LiveSearch,
  SEARCH_DELAY_MS,
  countLabel,
  searchUrl,
} from "../components/store";
import { cartKey } from "../lib/cart";

// jsdom no implementa <dialog>.showModal(): se simula.
const showModal = jest.fn(function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
});
const closeDialog = jest.fn(function (this: HTMLDialogElement) {
  this.removeAttribute("open");
  this.dispatchEvent(new Event("close"));
});
beforeAll(() => {
  const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto.showModal = showModal;
  proto.close = closeDialog;
});

beforeEach(() => {
  jest.useFakeTimers();
  replace.mockClear();
  showModal.mockClear();
  closeDialog.mockClear();
  mockPath = "/catalogo";
  mockQuery = "";
  window.localStorage.clear();
});
afterEach(() => jest.useRealTimers());

describe("searchUrl", () => {
  it("pone q, vuelve a la página 1 y conserva el resto de los filtros", () => {
    const current = new URLSearchParams("category=Bebidas&page=3&in_stock=1");
    expect(searchUrl("/pedir/mi-tienda", current, "harina")).toBe(
      "/pedir/mi-tienda?category=Bebidas&in_stock=1&q=harina",
    );
  });

  it("quita q si el texto queda vacío o son espacios", () => {
    expect(searchUrl("/catalogo", new URLSearchParams("q=ron&category=A"), "   ")).toBe(
      "/catalogo?category=A",
    );
    expect(searchUrl("/catalogo", new URLSearchParams("q=ron"), "")).toBe("/catalogo");
  });

  it("recorta los espacios y codifica los caracteres especiales", () => {
    expect(searchUrl("/catalogo", new URLSearchParams(), "  a&b c ")).toBe("/catalogo?q=a%26b+c");
  });
});

describe("LiveSearch", () => {
  const setup = (props: { hidden?: Record<string, string> } = {}) =>
    render(<LiveSearch label="Buscar productos" placeholder="Buscar" {...props} />);
  const box = () => screen.getByRole("searchbox", { name: "Buscar productos" });

  it("busca al escribir, sin Enter, después de una pausa", () => {
    setup();
    fireEvent.change(box(), { target: { value: "hari" } });
    expect(replace).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(SEARCH_DELAY_MS);
    });
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenCalledWith("/catalogo?q=hari", { scroll: false });
  });

  it("varias teclas seguidas son una sola búsqueda con el texto final", () => {
    setup();
    for (const v of ["h", "ha", "har", "hari"]) {
      fireEvent.change(box(), { target: { value: v } });
      act(() => {
        jest.advanceTimersByTime(100);
      });
    }
    expect(replace).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(SEARCH_DELAY_MS);
    });
    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace).toHaveBeenLastCalledWith("/catalogo?q=hari", { scroll: false });
  });

  it("conserva la categoría elegida y vuelve a la página 1", () => {
    mockQuery = "category=Bebidas&page=2";
    setup();
    fireEvent.change(box(), { target: { value: "ron" } });
    act(() => {
      jest.advanceTimersByTime(SEARCH_DELAY_MS);
    });
    expect(replace).toHaveBeenCalledWith("/catalogo?category=Bebidas&q=ron", { scroll: false });
  });

  it("Enter y la lupa buscan de inmediato, sin esperar", () => {
    setup();
    fireEvent.change(box(), { target: { value: "ron" } });
    fireEvent.click(screen.getByRole("button", { name: "Buscar" }));
    expect(replace).toHaveBeenCalledTimes(1);
    act(() => {
      jest.advanceTimersByTime(SEARCH_DELAY_MS * 2);
    });
    expect(replace).toHaveBeenCalledTimes(1); // el temporizador pendiente se canceló
  });

  it("borrar el texto devuelve el catálogo completo", () => {
    mockQuery = "q=ron";
    setup();
    expect(box()).toHaveValue("ron");
    fireEvent.click(screen.getByRole("button", { name: "Borrar la búsqueda" }));
    expect(box()).toHaveValue("");
    expect(replace).toHaveBeenCalledWith("/catalogo", { scroll: false });
  });

  it("no pide nada si el texto es el mismo que ya se ve", () => {
    mockQuery = "q=ron";
    setup();
    fireEvent.change(box(), { target: { value: "ron " } });
    act(() => {
      jest.advanceTimersByTime(SEARCH_DELAY_MS);
    });
    expect(replace).not.toHaveBeenCalled();
  });

  it("el botón de borrar solo aparece con texto", () => {
    setup();
    expect(screen.queryByRole("button", { name: "Borrar la búsqueda" })).toBeNull();
    fireEvent.change(box(), { target: { value: "a" } });
    expect(screen.getByRole("button", { name: "Borrar la búsqueda" })).toBeInTheDocument();
  });

  it("sin JavaScript el formulario sigue siendo una búsqueda normal que conserva los filtros", () => {
    const { container } = setup({ hidden: { category: "Bebidas" } });
    const form = container.querySelector("form")!;
    expect(form).toHaveAttribute("action", "/catalogo");
    expect(form).toHaveAttribute("method", "get");
    expect(form.querySelector('input[name="category"]')).toHaveValue("Bebidas");
    expect(box()).toHaveAttribute("name", "q");
  });

  it("si la dirección cambia desde fuera, el campo la sigue, pero no pisa lo que se está escribiendo", () => {
    mockQuery = "q=ron";
    const { rerender } = setup();
    mockQuery = "q=vino";
    rerender(<LiveSearch label="Buscar productos" placeholder="Buscar" />);
    expect(box()).toHaveValue("vino");
    box().focus();
    fireEvent.change(box(), { target: { value: "vinagre" } });
    mockQuery = "q=vin";
    rerender(<LiveSearch label="Buscar productos" placeholder="Buscar" />);
    expect(box()).toHaveValue("vinagre");
  });
});

describe("CartButton", () => {
  const seed = (scope: string, skus: string[]) =>
    window.localStorage.setItem(
      cartKey(scope),
      JSON.stringify(skus.map((sku) => ({ sku, quantity: 1 }))),
    );

  it("es un enlace con icono y número, sin la palabra a la vista", () => {
    seed("u1", ["A", "B"]);
    render(<CartButton scope="u1" href="/carrito" />);
    const link = screen.getByRole("link", { name: "Carrito, 2 productos" });
    expect(link).toHaveAttribute("href", "/carrito");
    // Lo que se ve es el icono y el número: ningún texto visible dice «Carrito».
    expect(link.textContent).toBe("2");
    expect(screen.getByTestId("cart-count")).toHaveTextContent("2");
  });

  it("vacío: nombre accesible «vacío» y la burbuja oculta", () => {
    render(<CartButton scope="u1" href="/carrito" />);
    expect(screen.getByRole("link", { name: "Carrito, vacío" })).toBeInTheDocument();
    expect(screen.getByTestId("cart-count")).toHaveClass("hidden");
  });

  it("singular con un producto y etiqueta propia en la tienda pública", () => {
    seed("pub", ["A"]);
    render(<CartButton scope="pub" href="/pedir/t/pedido" label="Mi pedido" testId="cart-link" />);
    expect(screen.getByTestId("cart-link")).toHaveAccessibleName("Mi pedido, 1 producto");
  });

  it("abrevia más de 99", () => {
    expect(countLabel(7)).toBe("7");
    expect(countLabel(99)).toBe("99");
    expect(countLabel(100)).toBe("99+");
  });
});

describe("CategoryDrawer", () => {
  const props = {
    storeName: "Distribuidora Demo",
    all: { label: "Todas las categorías", href: "/catalogo", active: false },
    categories: [
      { label: "Bebidas", href: "/catalogo?category=Bebidas", count: 12, active: true },
      { label: "Víveres", href: "/catalogo?category=V%C3%ADveres", count: 30 },
    ],
    filters: [{ label: "Solo disponibles", href: "/catalogo?in_stock=1" }],
  };

  it("la hamburguesa está cerrada al inicio y abre el panel modal", () => {
    render(<CategoryDrawer {...props} />);
    const button = screen.getByRole("button", { name: "Categorías" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    fireEvent.click(button);
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(button).toHaveAttribute("aria-expanded", "true");
  });

  it("lista las categorías con su cuenta, marca la activa y ofrece los filtros", () => {
    render(<CategoryDrawer {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Categorías" }));
    const nav = screen.getByRole("navigation", { name: "Categorías de productos", hidden: true });
    const links = Array.from(nav.querySelectorAll("a")).map((a) => a.textContent);
    expect(links).toEqual(["Todas las categorías", "Bebidas12", "Víveres30", "Solo disponibles"]);
    expect(nav.querySelector('a[aria-current="page"]')).toHaveTextContent("Bebidas");
    expect(nav.querySelector('a[href="/catalogo?category=V%C3%ADveres"]')).not.toBeNull();
  });

  it("elegir una categoría cierra el panel", () => {
    render(<CategoryDrawer {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Categorías" }));
    fireEvent.click(screen.getByText("Víveres"));
    expect(closeDialog).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Categorías" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("el botón de cerrar y el clic en el fondo cierran el panel", () => {
    render(<CategoryDrawer {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Categorías" }));
    fireEvent.click(screen.getByRole("button", { name: "Cerrar las categorías", hidden: true }));
    expect(closeDialog).toHaveBeenCalledTimes(2); // una al abrir (cambio de dirección en el montaje) + esta
    const dialog = screen.getByTestId("categories-drawer");
    closeDialog.mockClear();
    fireEvent.click(dialog); // clic sobre el propio <dialog> = el fondo
    expect(closeDialog).toHaveBeenCalledTimes(1);
  });
});

describe("AccountMenu", () => {
  const links = [{ label: "Mis pedidos", href: "/pedidos" }];

  it("está cerrado hasta que se abre y entonces muestra enlaces y contenido", () => {
    render(
      <AccountMenu links={links}>
        <button type="button">Salir</button>
      </AccountMenu>,
    );
    expect(screen.queryByRole("link", { name: "Mis pedidos" })).toBeNull();
    const button = screen.getByRole("button", { name: "Mi cuenta" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Mis pedidos" })).toHaveAttribute("href", "/pedidos");
    expect(screen.getByRole("button", { name: "Salir" })).toBeInTheDocument();
  });

  it("Esc cierra y devuelve el foco al botón", () => {
    render(<AccountMenu links={links} />);
    const button = screen.getByRole("button", { name: "Mi cuenta" });
    fireEvent.click(button);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("account-panel")).toBeNull();
    expect(button).toHaveFocus();
  });

  it("un clic fuera lo cierra; uno dentro no", () => {
    render(
      <div>
        <p>afuera</p>
        <AccountMenu links={links} />
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Mi cuenta" }));
    fireEvent.pointerDown(screen.getByTestId("account-panel"));
    expect(screen.getByTestId("account-panel")).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByText("afuera"));
    expect(screen.queryByTestId("account-panel")).toBeNull();
  });

  it("elegir un enlace lo cierra", () => {
    render(<AccountMenu links={links} />);
    fireEvent.click(screen.getByRole("button", { name: "Mi cuenta" }));
    fireEvent.click(screen.getByRole("link", { name: "Mis pedidos" }));
    expect(screen.queryByTestId("account-panel")).toBeNull();
  });
});

describe("FilterChip", () => {
  it("muestra el filtro y un enlace para quitarlo con nombre claro", () => {
    render(
      <FilterChip
        label="Bebidas"
        removeHref="/catalogo"
        removeLabel="Quitar la categoría Bebidas"
      />,
    );
    expect(screen.getByTestId("filter-chip")).toHaveTextContent("Bebidas");
    expect(screen.getByRole("link", { name: "Quitar la categoría Bebidas" })).toHaveAttribute(
      "href",
      "/catalogo",
    );
  });
});
