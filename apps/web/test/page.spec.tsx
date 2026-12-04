import { render, screen } from "@testing-library/react";

const getUser = jest.fn();
const fetchPublicStores = jest.fn();

jest.mock("../lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser } }),
}));
jest.mock("../lib/public-store", () => ({ fetchPublicStores: () => fetchPublicStores() }));

import Home from "../app/page";

const stores = [
  { slug: "bodega-sur", name: "Bodega Sur", product_count: 12 },
  { slug: "ferreteria-lopez", name: "Ferretería López", product_count: 1 },
];

async function renderHome() {
  render(await Home());
}

beforeEach(() => {
  getUser.mockResolvedValue({ data: { user: null } });
  fetchPublicStores.mockResolvedValue(stores);
});

describe("Home (portada con las tiendas)", () => {
  it("anuncia que se pide sin cuenta y lista cada tienda con su enlace", async () => {
    await renderHome();
    expect(
      screen.getByRole("heading", { level: 1, name: /Pide en la tienda/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Bodega Sur/ })).toHaveAttribute(
      "href",
      "/pedir/bodega-sur",
    );
    expect(screen.getByRole("link", { name: /Ferretería López/ })).toHaveAttribute(
      "href",
      "/pedir/ferreteria-lopez",
    );
  });

  it("sin sesión ofrece «Iniciar sesión» (login) y «Crear cuenta» para el mayorista", async () => {
    await renderHome();
    expect(screen.getByTestId("home-login")).toHaveAttribute("href", "/login");
    expect(screen.queryByTestId("home-account")).toBeNull();
    expect(screen.getByRole("link", { name: "Crear cuenta" })).toHaveAttribute("href", "/registro");
  });

  it("con sesión ofrece «Mi catálogo» y ya no «Iniciar sesión»", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
    await renderHome();
    expect(screen.getByTestId("home-account")).toHaveAttribute("href", "/catalogo");
    expect(screen.queryByTestId("home-login")).toBeNull();
  });

  it("sin tiendas lo dice con claridad", async () => {
    fetchPublicStores.mockResolvedValue([]);
    await renderHome();
    expect(screen.getByTestId("no-stores")).toHaveTextContent("Todavía no hay tiendas");
  });

  it("si la API no responde avisa sin romper la página y el login sigue a mano", async () => {
    fetchPublicStores.mockResolvedValue(null);
    await renderHome();
    expect(screen.getByRole("alert")).toHaveTextContent("No pudimos cargar las tiendas");
    expect(screen.getByTestId("home-login")).toBeInTheDocument();
  });
});
