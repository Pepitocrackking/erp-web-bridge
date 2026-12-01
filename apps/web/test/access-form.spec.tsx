import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readAccessFields } from "../lib/access";

const requestAccess = jest.fn();
jest.mock("../app/acceso/actions", () => ({
  requestAccess: (...args: unknown[]) => requestAccess(...args),
}));

import { AccessForm } from "../app/acceso/access-form";

describe("readAccessFields", () => {
  it("devuelve lo escrito sin recortar ni validar, y el consentimiento como booleano", () => {
    const fd = new FormData();
    fd.set("empresa", " demo ");
    fd.set("taxId", "J-1");
    fd.set("whatsappConsent", "on");
    expect(readAccessFields(fd)).toEqual({
      empresa: " demo ",
      taxId: "J-1",
      businessName: "",
      whatsappPhone: "",
      whatsappConsent: true,
    });
  });
});

describe("AccessForm tras un error del servidor", () => {
  beforeEach(() => requestAccess.mockReset());

  it("conserva lo escrito (React 19 vacía el formulario tras la acción)", async () => {
    requestAccess.mockImplementation(async (_prev: unknown, fd: FormData) => ({
      error: "No existe una empresa con ese código.",
      fields: readAccessFields(fd),
    }));
    render(<AccessForm empresa="" />);

    fireEvent.change(screen.getByLabelText("Código de la empresa"), {
      target: { value: "fantasma" },
    });
    fireEvent.change(screen.getByLabelText(/^RIF o cédula/), { target: { value: "J-30000001-1" } });
    fireEvent.change(screen.getByLabelText(/^Razón social/), { target: { value: "Mi Tienda" } });
    fireEvent.change(screen.getByLabelText(/^Tu teléfono/), {
      target: { value: "+58 414 1234567" },
    });
    fireEvent.click(screen.getByLabelText(/Acepto que me escriban/));
    fireEvent.click(screen.getByRole("button", { name: "Solicitar acceso" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("No existe una empresa");
    await waitFor(() => {
      expect(screen.getByLabelText("Código de la empresa")).toHaveValue("fantasma");
    });
    expect(screen.getByLabelText(/^RIF o cédula/)).toHaveValue("J-30000001-1");
    expect(screen.getByLabelText(/^Razón social/)).toHaveValue("Mi Tienda");
    expect(screen.getByLabelText(/^Tu teléfono/)).toHaveValue("+58 414 1234567");
    expect(screen.getByLabelText(/Acepto que me escriban/)).toBeChecked();
  });
});
