import { fireEvent, render, screen, within } from "@testing-library/react";
import { LoginLink, StoreCard, StoreDirectory } from "../components/store";
import {
  filterStores,
  productCountLabel,
  STORE_SEARCH_FROM,
  storeInitial,
  storeTone,
} from "../lib/store-theme";

const store = (slug: string, name: string, product_count = 3) => ({ slug, name, product_count });
const many = Array.from({ length: STORE_SEARCH_FROM }, (_, i) =>
  store(`tienda-${i}`, `Tienda ${i + 1}`, i),
);

describe("tema de las tiendas (lib/store-theme)", () => {
  it("el mismo slug da siempre el mismo degradado, y es uno verde de la lista", () => {
    expect(storeTone("ferreteria-lopez")).toBe(storeTone("ferreteria-lopez"));
    expect(storeTone("ferreteria-lopez")).toMatch(/^from-\S+ to-\S+$/);
  });

  it("tiendas distintas no se ven todas iguales", () => {
    const tones = new Set(
      ["a", "bodega-central", "farmacia-sur", "ferreteria", "x1", "zeta"].map(storeTone),
    );
    expect(tones.size).toBeGreaterThan(1);
  });

  it("la inicial es la primera letra o número, en mayúscula, con tildes", () => {
    expect(storeInitial("ferretería López")).toBe("F");
    expect(storeInitial("  #1 Bodega")).toBe("1");
    expect(storeInitial("ñandú")).toBe("Ñ");
    expect(storeInitial("---")).toBe("T");
  });

  it("dice cuántos productos hay, en singular y plural", () => {
    expect(productCountLabel(0)).toBe("Sin productos todavía");
    expect(productCountLabel(1)).toBe("1 producto");
    expect(productCountLabel(27)).toBe("27 productos");
  });

  it("filtrar ignora tildes y mayúsculas y pide todas las palabras", () => {
    const list = [
      store("a", "Ferretería López"),
      store("b", "Bodega López"),
      store("c", "Farmacia Sur"),
    ];
    expect(filterStores(list, "ferreteria").map((s) => s.slug)).toEqual(["a"]);
    expect(filterStores(list, "LOPEZ").map((s) => s.slug)).toEqual(["a", "b"]);
    expect(filterStores(list, "bodega lopez").map((s) => s.slug)).toEqual(["b"]);
    expect(filterStores(list, "   ")).toHaveLength(3);
    expect(filterStores(list, "zzz")).toEqual([]);
  });
});

describe("StoreCard", () => {
  it("es un enlace a la tienda y su nombre accesible dice el nombre, los productos y la acción", () => {
    render(<StoreCard slug="bodega-sur" name="Bodega Sur" productCount={12} />);
    const link = screen.getByRole("link", { name: /Bodega Sur/ });
    expect(link).toHaveAttribute("href", "/pedir/bodega-sur");
    expect(link).toHaveTextContent("12 productos");
    expect(link).toHaveTextContent("Hacer un pedido");
  });

  it("los trazos verdes se ven siempre: la franja, el borde y el círculo de la flecha no dependen del ratón", () => {
    render(<StoreCard slug="a" name="A" productCount={1} />);
    const accent = screen.getByTestId("store-card-accent");
    expect(accent.className).toContain("h-1.5");
    expect(accent.className).not.toContain("scale-x-0");
    expect(accent.className).toContain("bg-gradient-to-r");
    expect(screen.getByTestId("store-card").className).toContain("ring-brand-600/30");
    expect(screen.getByTestId("store-card-arrow").className).toContain("bg-brand-50");
  });

  it("se mueve al pasar el ratón (elevación, franja, icono y flecha) y lo apaga con «reducir movimiento»", () => {
    render(<StoreCard slug="a" name="A" productCount={1} />);
    const link = screen.getByTestId("store-card");
    expect(link.className).toContain("hover:-translate-y-1.5");
    expect(link.className).toContain("motion-reduce:hover:translate-y-0");
    expect(link.className).toContain("hover:ring-brand-600");
    expect(link.innerHTML).toContain("group-hover:h-2");
    expect(link.innerHTML).toContain("group-hover:scale-110");
    expect(link.innerHTML).toContain("group-hover:translate-x-1.5");
    expect(link.innerHTML).toContain("group-hover:bg-brand-700");
  });

  it("el icono es decorativo: no se lee la inicial suelta", () => {
    const { container } = render(<StoreCard slug="a" name="Alfa" productCount={1} />);
    const tile = container.querySelector('span[aria-hidden="true"].size-14');
    expect(tile).toHaveTextContent("A");
  });
});

describe("StoreDirectory", () => {
  it("con pocas tiendas las muestra todas y no pone buscador", () => {
    render(<StoreDirectory stores={[store("a", "Alfa"), store("b", "Beta")]} />);
    expect(screen.getAllByTestId("store-card")).toHaveLength(2);
    expect(screen.queryByRole("searchbox", { name: "Buscar tienda" })).toBeNull();
  });

  it("con muchas, filtra mientras se escribe (sin Enter) y cuenta los resultados", () => {
    render(<StoreDirectory stores={many} />);
    expect(screen.getByTestId("store-count")).toHaveTextContent(`${many.length} tiendas`);
    fireEvent.change(screen.getByRole("searchbox", { name: "Buscar tienda" }), {
      target: { value: "tienda 3" },
    });
    const cards = screen.getAllByTestId("store-card");
    expect(cards).toHaveLength(1);
    expect(within(cards[0]!).getByText("Tienda 3")).toBeInTheDocument();
    expect(screen.getByTestId("store-count")).toHaveTextContent(`1 de ${many.length} tiendas`);
  });

  it("sin coincidencias lo dice con claridad y borrar vuelve a mostrar todo", () => {
    render(<StoreDirectory stores={many} />);
    const box = screen.getByRole("searchbox", { name: "Buscar tienda" });
    fireEvent.change(box, { target: { value: "zzz" } });
    expect(screen.queryAllByTestId("store-card")).toHaveLength(0);
    expect(screen.getByText("Ninguna tienda coincide con «zzz».")).toBeInTheDocument();
    fireEvent.change(box, { target: { value: "" } });
    expect(screen.getAllByTestId("store-card")).toHaveLength(many.length);
  });
});

describe("LoginLink", () => {
  it("lleva al login que ya existe y se llama «Iniciar sesión» aunque en teléfono sea solo icono", () => {
    render(<LoginLink />);
    const link = screen.getByRole("link", { name: "Iniciar sesión" });
    expect(link).toHaveAttribute("href", "/login");
  });
});
