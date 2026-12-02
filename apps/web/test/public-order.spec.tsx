import {
  catalogQuery,
  helpLink,
  mapPublicOrderFailure,
  pageHref,
  parsePublicParams,
  parsePublicQuantity,
  publicCartScope,
  waitText,
} from "../lib/public-order";

describe("parsePublicParams", () => {
  it("toma los filtros de la URL y recorta lo exagerado", () => {
    expect(
      parsePublicParams({ q: "  harina ", category: "Víveres", page: "3", in_stock: "1" }),
    ).toEqual({
      q: "harina",
      category: "Víveres",
      page: 3,
      inStock: true,
    });
    expect(parsePublicParams({ q: "x".repeat(200) }).q).toHaveLength(80);
  });

  it.each([["0"], ["-2"], ["abc"], ["1.5"], ["99999"], [undefined]])(
    "la página %p cae a 1",
    (page) => {
      expect(parsePublicParams({ page }).page).toBe(1);
    },
  );

  it("usa el primer valor si el parámetro se repite y por defecto no filtra", () => {
    expect(parsePublicParams({ q: ["a", "b"] }).q).toBe("a");
    expect(parsePublicParams({})).toEqual({ q: "", category: "", page: 1, inStock: false });
    expect(parsePublicParams({ in_stock: "0" }).inStock).toBe(false);
  });
});

describe("catalogQuery y pageHref", () => {
  const base = { q: "", category: "", page: 1, inStock: false };
  it("solo lleva los filtros que hay", () => {
    expect(catalogQuery(base)).toBe("limit=12");
    expect(catalogQuery({ q: "aceite", category: "Víveres", page: 2, inStock: true }, 12)).toBe(
      "q=aceite&category=V%C3%ADveres&in_stock=1&page=2&limit=12",
    );
  });
  it("el enlace cambia solo lo indicado", () => {
    const params = { q: "aceite", category: "", page: 2, inStock: false };
    expect(pageHref("mi-tienda", params, { page: 3 })).toBe("/pedir/mi-tienda?q=aceite&page=3");
    expect(pageHref("mi-tienda", params, { q: "", page: 1 })).toBe("/pedir/mi-tienda");
    expect(pageHref("mi-tienda", params, { inStock: true, page: 1 })).toBe(
      "/pedir/mi-tienda?q=aceite&in_stock=1",
    );
  });
});

describe("parsePublicQuantity", () => {
  it.each([
    ["1", 1],
    [" 25 ", 25],
    ["10000", 10_000],
  ])("%p → %p", (text, expected) => expect(parsePublicQuantity(text)).toBe(expected));
  it.each(["", "0", "-1", "1.5", "abc", "10001", "1e3"])("rechaza %p", (text) =>
    expect(parsePublicQuantity(text)).toBeNull(),
  );
});

describe("helpLink", () => {
  it("arma el enlace de wa.me sin el «+» y con el texto codificado", () => {
    const url = helpLink("+582869999999", "Bodega & Co");
    expect(url).toBe(
      "https://wa.me/582869999999?text=" +
        encodeURIComponent("Hola, necesito ayuda con mi pedido en Bodega & Co."),
    );
  });
  it("sin teléfono o con uno mal formado, no hay botón", () => {
    expect(helpLink(null, "x")).toBeNull();
    expect(helpLink("04121234567", "x")).toBeNull();
    expect(helpLink("+0412", "x")).toBeNull();
  });
});

describe("waitText", () => {
  it.each([
    [30, "1 minuto"],
    [90, "2 minutos"],
    [3000, "50 minutos"],
    [3600, "1 hora"],
    [5400, "2 horas"],
  ])("%p s → %s", (s, text) => expect(waitText(s)).toBe(text));
});

describe("mapPublicOrderFailure", () => {
  it("429 dice cuánto esperar y 404 que la tienda no recibe pedidos", () => {
    const limited = mapPublicOrderFailure(429, null, "1800");
    expect(limited).toMatchObject({ code: "rate_limited", retryAfterSeconds: 1800 });
    expect(limited.message).toContain("30 minutos");
    expect(mapPublicOrderFailure(429, null, null).message).toContain("más tarde");
    expect(mapPublicOrderFailure(404, null).code).toBe("not_found");
  });
  it("422 con SKU los devuelve para quitarlos; sin SKU es un error de datos", () => {
    expect(mapPublicOrderFailure(422, { skus: ["A", 1, "B"] })).toMatchObject({
      code: "unavailable_products",
      skus: ["A", "B"],
    });
    expect(mapPublicOrderFailure(422, { message: "otra cosa" }).code).toBe("invalid");
  });
  it("400, 411 y 413 son datos inválidos; el resto, un error inesperado que no duplica", () => {
    for (const s of [400, 411, 413]) expect(mapPublicOrderFailure(s, null).code).toBe("invalid");
    for (const s of [0, 500, 502]) {
      const f = mapPublicOrderFailure(s, null);
      expect(f.code).toBe("unexpected");
      expect(f.message).toContain("no se duplicará");
    }
  });
  it("no filtra textos del servidor al usuario", () => {
    expect(
      JSON.stringify(mapPublicOrderFailure(500, { message: "boom: DB password" })),
    ).not.toContain("boom");
  });
});

it("cada tienda tiene su propio carrito", () => {
  expect(publicCartScope("a")).not.toBe(publicCartScope("b"));
});
