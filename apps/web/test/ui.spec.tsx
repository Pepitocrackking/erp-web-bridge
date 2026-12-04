import { render, screen } from "@testing-library/react";
import { Badge, Button, ButtonLink, CartIcon, Skeleton, buttonVariants } from "../components/ui";

describe("Button", () => {
  it("por defecto es de tipo button (no envía formularios por accidente)", () => {
    render(<Button>Aceptar</Button>);
    expect(screen.getByRole("button", { name: "Aceptar" })).toHaveAttribute("type", "button");
  });

  it("type=submit se respeta", () => {
    render(<Button type="submit">Enviar</Button>);
    expect(screen.getByRole("button", { name: "Enviar" })).toHaveAttribute("type", "submit");
  });

  it.each([
    ["primary", "bg-brand-700"],
    ["buy", "bg-brand-800"],
    ["secondary", "border-brand-700"],
    ["danger", "bg-danger-700"],
    ["ghost", "hover:underline"],
    ["ghostDanger", "text-danger-700"],
  ] as const)("la variante %s aplica su estilo", (variant, cls) => {
    render(<Button variant={variant}>X</Button>);
    expect(screen.getByRole("button")).toHaveClass(cls);
  });

  it("los tamaños cambian el relleno y fullWidth ocupa todo el ancho", () => {
    const { rerender } = render(<Button size="sm">X</Button>);
    expect(screen.getByRole("button")).toHaveClass("py-1");
    rerender(
      <Button size="lg" fullWidth>
        X
      </Button>,
    );
    expect(screen.getByRole("button")).toHaveClass("py-3", "w-full");
  });

  it("el icono es decorativo y no cambia el nombre accesible", () => {
    render(<Button icon={<CartIcon data-testid="ico" />}>Comprar</Button>);
    expect(screen.getByRole("button", { name: "Comprar" })).toBeInTheDocument();
    expect(screen.getByTestId("ico")).toHaveAttribute("aria-hidden", "true");
  });

  it("cargando: se deshabilita, marca aria-busy y muestra el indicador", () => {
    const onClick = jest.fn();
    render(
      <Button loading icon={<CartIcon data-testid="ico" />} onClick={onClick}>
        Enviando…
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Enviando…" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(button.querySelector("svg.animate-spin")).not.toBeNull();
    expect(screen.queryByTestId("ico")).toBeNull();
    button.click();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("solo icono: el aria-label es su nombre", () => {
    render(<Button size="icon" aria-label="Quitar" icon={<CartIcon />} />);
    expect(screen.getByRole("button", { name: "Quitar" })).toHaveClass("size-9");
  });

  it("un botón de solo icono sin aria-label no compila", () => {
    // @ts-expect-error size="icon" exige aria-label
    const bad = <Button size="icon" icon={<CartIcon />} />;
    expect(bad).toBeTruthy();
  });
});

describe("ButtonLink", () => {
  it("es un enlace con el estilo del botón", () => {
    render(
      <ButtonLink href="/carrito" variant="secondary">
        Carrito
      </ButtonLink>,
    );
    const link = screen.getByRole("link", { name: "Carrito" });
    expect(link).toHaveAttribute("href", "/carrito");
    expect(link).toHaveClass("border-brand-700");
  });
});

describe("buttonVariants", () => {
  it("se puede usar sobre otros elementos (p. ej. un summary)", () => {
    expect(buttonVariants({ variant: "danger", size: "sm" })).toContain("bg-danger-700");
  });
});

describe("Badge", () => {
  it("aplica el tono y deja el texto como contenido", () => {
    render(<Badge tone="success">Disponible</Badge>);
    expect(screen.getByText("Disponible")).toHaveClass("bg-brand-100", "rounded-full");
  });

  it("sin tono es neutro", () => {
    render(<Badge>Agotado</Badge>);
    expect(screen.getByText("Agotado")).toHaveClass("bg-slate-200");
  });

  it.each([
    ["warning", "bg-warn-50"],
    ["info", "bg-info-50"],
    ["danger", "bg-danger-50"],
  ] as const)("el tono %s tiene su fondo", (tone, cls) => {
    render(<Badge tone={tone}>x</Badge>);
    expect(screen.getByText("x")).toHaveClass(cls);
  });
});

describe("Skeleton", () => {
  it("es decorativo: no lo lee un lector de pantalla", () => {
    const { container } = render(<Skeleton className="h-4 w-20" />);
    const el = container.firstElementChild!;
    expect(el).toHaveAttribute("aria-hidden", "true");
    expect(el).toHaveClass("animate-pulse", "h-4", "w-20");
  });
});
