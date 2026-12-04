import { fireEvent, render, screen } from "@testing-library/react";
import { ProductCard } from "../app/catalogo/product-card";
import type { CatalogItem } from "../lib/catalog";

const item: CatalogItem = {
  id: "p1",
  sku: "P00001",
  name: "Harina de maíz 1 kg",
  description: null,
  category: "Alimentos",
  imageUrl: null,
  priceUsd: 1234.5,
  priceBs: 45062.25,
  tiers: [],
  pricing: { basePriceUsd: 1234.5, listPriceUsd: null, tiers: [] },
  rateBs: 36.5,
  stock: { text: "Quedan 4", level: "low" },
};

describe("ProductCard", () => {
  it("muestra el precio en USD y en Bs con formato venezolano", () => {
    render(<ProductCard item={item} />);
    expect(screen.getByTestId("price-usd")).toHaveTextContent("$ 1.234,50");
    expect(screen.getByTestId("price-bs")).toHaveTextContent("Bs. 45.062,25");
  });

  it("muestra nombre, código, categoría y existencia", () => {
    render(<ProductCard item={item} />);
    expect(screen.getByRole("heading", { name: "Harina de maíz 1 kg" })).toBeInTheDocument();
    expect(screen.getByText("Código P00001")).toBeInTheDocument();
    expect(screen.getByText("Alimentos")).toBeInTheDocument();
    expect(screen.getByText("Quedan 4")).toBeInTheDocument();
  });

  it("con imagen la muestra con texto alternativo; sin imagen, un marcador", () => {
    const { rerender } = render(<ProductCard item={item} />);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    rerender(<ProductCard item={{ ...item, imageUrl: "https://example.com/a.jpg" }} />);
    expect(screen.getByRole("img", { name: "Harina de maíz 1 kg" })).toHaveAttribute(
      "src",
      "https://example.com/a.jpg",
    );
  });
});

describe("ProductCard: precios por volumen", () => {
  it("lista los tramos del comprador en orden", () => {
    render(
      <ProductCard
        item={{
          ...item,
          tiers: [
            { minQuantity: 10, priceUsd: 8.5, priceBs: 310.25 },
            { minQuantity: 50, priceUsd: 7, priceBs: 255.5 },
          ],
        }}
      />,
    );
    const rows = screen.getAllByTestId("tier-item");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Desde 10 unidades: $ 8,50 c/u");
    expect(rows[1]).toHaveTextContent("Desde 50 unidades: $ 7,00 c/u");
  });

  it("sin tramos no muestra la lista", () => {
    render(<ProductCard item={item} />);
    expect(screen.queryByTestId("tier-list")).toBeNull();
  });
});

describe("ProductCard: cotización en vivo por cantidad", () => {
  const tiered: CatalogItem = {
    ...item,
    priceUsd: 4.23,
    priceBs: 154.4,
    pricing: {
      basePriceUsd: 5,
      listPriceUsd: 4.23,
      tiers: [
        { minQuantity: 10, priceUsd: 4.02 },
        { minQuantity: 50, priceUsd: 3.81 },
      ],
    },
    stock: { text: "Disponible", level: "ok" },
  };
  const qty = () => screen.getByRole("spinbutton", { name: `Cantidad de ${item.name}` });
  const add = () => screen.getByRole("button", { name: `Agregar ${item.name} al carrito` });

  beforeEach(() => window.localStorage.clear());

  it("con cantidad 1 muestra el unitario de la lista y el total de una unidad", () => {
    render(<ProductCard item={tiered} buyerId="u1" />);
    expect(screen.getByTestId("live-unit")).toHaveTextContent("$ 4,23");
    expect(screen.getByTestId("live-total-usd")).toHaveTextContent("$ 4,23");
    expect(screen.getByTestId("live-total-bs")).toHaveTextContent("Bs. 154,40");
    expect(screen.getByTestId("live-next")).toHaveTextContent("Compra 9 más y paga $ 4,02 c/u");
    expect(screen.queryByTestId("live-applied")).toBeNull();
  });

  it("al cambiar la cantidad recalcula en la misma tarjeta y marca el tramo", () => {
    render(<ProductCard item={tiered} buyerId="u1" />);
    fireEvent.change(qty(), { target: { value: "10" } });
    expect(screen.getByTestId("live-unit")).toHaveTextContent("$ 4,02");
    expect(screen.getByTestId("live-total-usd")).toHaveTextContent("$ 40,20");
    expect(screen.getByTestId("live-total-bs")).toHaveTextContent("Bs. 1.467,30");
    expect(screen.getByTestId("live-applied")).toHaveTextContent(
      "Con 10 unidades pagas $ 4,02 c/u: ahorras $ 2,10",
    );
    // El precio grande de la tarjeta sigue siendo el de una unidad.
    expect(screen.getByTestId("price-usd")).toHaveTextContent("$ 4,23");

    fireEvent.change(qty(), { target: { value: "9" } });
    expect(screen.getByTestId("live-total-usd")).toHaveTextContent("$ 38,07");
    expect(screen.queryByTestId("live-applied")).toBeNull();
  });

  it.each(["", "0", "-2", "2,5", "abc"])(
    "cantidad %j: sin total, botón deshabilitado y sin errores",
    (value) => {
      render(<ProductCard item={tiered} buyerId="u1" />);
      fireEvent.change(qty(), { target: { value } });
      expect(screen.queryByTestId("live-total-usd")).toBeNull();
      expect(add()).toBeDisabled();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("sin existencias no cotiza ni deja agregar", () => {
    render(
      <ProductCard item={{ ...tiered, stock: { text: "Agotado", level: "out" } }} buyerId="u1" />,
    );
    expect(screen.queryByTestId("live-total-usd")).toBeNull();
    expect(add()).toBeDisabled();
  });

  it("el personal (sin comprador) no ve cotización ni botón de agregar", () => {
    render(<ProductCard item={tiered} />);
    expect(screen.queryByTestId("live-quote")).toBeNull();
  });
});
