import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { Alert, UiProvider, notify, useConfirm } from "../components/ui";

// jsdom no implementa <dialog>.showModal(): lo simulamos con el atributo `open`, que es lo que
// el componente y los lectores de pantalla observan.
beforeAll(() => {
  const proto = HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
});

describe("Alert", () => {
  it.each([
    ["error", "alert"],
    ["warning", "alert"],
    ["success", "status"],
    ["info", "status"],
  ] as const)("el tono %s usa el rol %s", (tone, role) => {
    render(<Alert tone={tone}>Mensaje</Alert>);
    expect(screen.getByRole(role)).toHaveTextContent("Mensaje");
    expect(screen.getByRole(role)).toHaveAttribute("data-tone", tone);
  });

  it("el icono es decorativo y el texto es lo único que se lee", () => {
    render(<Alert tone="error">Correo o contraseña incorrectos</Alert>);
    const alert = screen.getByRole("alert");
    expect(alert.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(alert).toHaveTextContent(/^Correo o contraseña incorrectos$/);
  });

  it("se enlaza a un campo con id y aria-describedby, y deja pasar data-testid", () => {
    render(
      <>
        <input aria-label="Correo" aria-describedby="err" />
        <Alert tone="error" id="err" data-testid="caja">
          Falta el correo
        </Alert>
      </>,
    );
    expect(screen.getByLabelText("Correo")).toHaveAccessibleDescription("Falta el correo");
    expect(screen.getByTestId("caja")).toHaveAttribute("id", "err");
  });

  it("el rol se puede forzar", () => {
    render(
      <Alert tone="info" role="alert">
        Aviso
      </Alert>,
    );
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});

describe("notify + Toaster", () => {
  it("muestra el aviso en la región de notificaciones, en español", async () => {
    render(<UiProvider>contenido</UiProvider>);
    expect(screen.getByLabelText(/^Notificaciones/)).toBeInTheDocument();
    act(() => {
      notify.success("Agregado al carrito");
    });
    expect(await screen.findByText("Agregado al carrito")).toBeInTheDocument();
  });
});

function Harness({ onResult }: { onResult: (value: boolean) => void }) {
  const confirm = useConfirm();
  const [, force] = useState(0);
  return (
    <button
      onClick={async () => {
        onResult(
          await confirm({
            title: "¿Vaciar el carrito?",
            message: "Se quitarán todos los productos.",
            confirmLabel: "Sí, vaciar",
            tone: "danger",
          }),
        );
        force((n) => n + 1);
      }}
    >
      Abrir
    </button>
  );
}

describe("useConfirm", () => {
  function setup() {
    const onResult = jest.fn();
    render(
      <UiProvider>
        <Harness onResult={onResult} />
      </UiProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Abrir" }));
    return onResult;
  }

  it("abre un diálogo accesible con título, mensaje y botones en español", async () => {
    setup();
    const dialog = await screen.findByRole("alertdialog", { name: "¿Vaciar el carrito?" });
    expect(dialog).toHaveAttribute("open");
    expect(dialog).toHaveAccessibleDescription("Se quitarán todos los productos.");
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sí, vaciar" })).toBeInTheDocument();
  });

  it("en una acción destructiva el foco empieza en «Cancelar»", async () => {
    setup();
    await screen.findByRole("alertdialog");
    expect(screen.getByRole("button", { name: "Cancelar" })).toHaveFocus();
  });

  it("aceptar resuelve true y cierra el diálogo", async () => {
    const onResult = setup();
    fireEvent.click(await screen.findByRole("button", { name: "Sí, vaciar" }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(true));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("cancelar resuelve false", async () => {
    const onResult = setup();
    fireEvent.click(await screen.findByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Esc (evento cancel del <dialog>) resuelve false", async () => {
    const onResult = setup();
    const dialog = await screen.findByRole("alertdialog");
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false));
  });

  it("un clic en el fondo resuelve false; un clic dentro no cierra", async () => {
    const onResult = setup();
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("heading", { name: "¿Vaciar el carrito?" }));
    expect(onResult).not.toHaveBeenCalled();
    fireEvent.click(dialog);
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false));
  });

  it("fuera de <UiProvider> falla con un mensaje claro", () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Harness onResult={() => {}} />)).toThrow(/UiProvider/);
    spy.mockRestore();
  });
});
