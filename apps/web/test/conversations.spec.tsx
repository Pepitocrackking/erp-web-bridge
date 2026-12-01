import {
  apiErrorText,
  contactKindLabel,
  contactLabel,
  parsePhoneParam,
  phoneToDigits,
} from "../lib/conversations";

describe("parsePhoneParam", () => {
  it("acepta solo dígitos con código de país y rechaza lo demás", () => {
    expect(parsePhoneParam("584141234567")).toBe("584141234567");
    expect(parsePhoneParam("+584141234567")).toBeNull();
    expect(parsePhoneParam("0414123456")).toBeNull();
    expect(parsePhoneParam("58414; DROP")).toBeNull();
    expect(parsePhoneParam("")).toBeNull();
    expect(parsePhoneParam(undefined)).toBeNull();
  });
});

describe("etiquetas", () => {
  it("el nombre y, sin él, el teléfono", () => {
    expect(contactLabel({ name: "Bodega Uno", phone: "+5841" })).toBe("Bodega Uno");
    expect(contactLabel({ name: null, phone: "+584141234567" })).toBe("+584141234567");
    expect(contactKindLabel("customer")).toBe("Comprador");
    expect(contactKindLabel("consumer")).toBe("Consumidor final");
    expect(contactKindLabel("unknown")).toBe("Sin registrar");
  });
  it("phoneToDigits quita el «+»", () => {
    expect(phoneToDigits("+584141234567")).toBe("584141234567");
  });
});

describe("apiErrorText", () => {
  it("lee el mensaje de la API en sus formas", () => {
    expect(apiErrorText({ message: "No" }, "x")).toBe("No");
    expect(apiErrorText({ message: ["Escribe un mensaje"] }, "x")).toBe("Escribe un mensaje");
    expect(apiErrorText({ message: { code: "c", message: "Toma el control" } }, "x")).toBe(
      "Toma el control",
    );
    expect(apiErrorText(null, "caída")).toBe("caída");
    expect(apiErrorText({}, "caída")).toBe("caída");
  });
});
