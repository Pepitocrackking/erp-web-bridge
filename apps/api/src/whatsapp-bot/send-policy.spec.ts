import {
  BOT_TTL_MS,
  WINDOW_MS,
  decideDelivery,
  inboundVerdict,
  retryDelaySeconds,
} from "./send-policy";

const now = new Date("2026-12-01T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

describe("decideDelivery", () => {
  it("el bot contesta con texto libre dentro de la ventana", () => {
    expect(
      decideDelivery({ author: "bot", createdAt: ago(1000), lastInboundAt: ago(2000), now }),
    ).toEqual({ mode: "freeform" });
  });

  it("una respuesta del bot que no salió a tiempo caduca, aunque la ventana siga abierta", () => {
    const d = decideDelivery({
      author: "bot",
      createdAt: ago(BOT_TTL_MS + 1),
      lastInboundAt: ago(BOT_TTL_MS + 1000),
      now,
    });
    expect(d.mode).toBe("expire");
  });

  it("el bot nunca reabre una conversación con plantilla", () => {
    expect(
      decideDelivery({
        author: "bot",
        createdAt: ago(1000),
        lastInboundAt: ago(WINDOW_MS + 1),
        now,
      }).mode,
    ).toBe("expire");
    expect(
      decideDelivery({ author: "bot", createdAt: ago(1000), lastInboundAt: null, now }).mode,
    ).toBe("expire");
  });

  it("una persona de la tienda escribe libre dentro de la ventana y con plantilla fuera", () => {
    expect(
      decideDelivery({
        author: "staff",
        createdAt: ago(10 * 60 * 60 * 1000),
        lastInboundAt: ago(20 * 60 * 60 * 1000),
        now,
      }).mode,
    ).toBe("freeform");
    expect(
      decideDelivery({
        author: "staff",
        createdAt: ago(1000),
        lastInboundAt: ago(WINDOW_MS + 1),
        now,
      }).mode,
    ).toBe("template");
    expect(
      decideDelivery({ author: "staff", createdAt: ago(1000), lastInboundAt: null, now }).mode,
    ).toBe("template");
  });

  it("el borde de la ventana: justo dentro es libre, justo fuera es plantilla", () => {
    expect(
      decideDelivery({ author: "staff", createdAt: now, lastInboundAt: ago(WINDOW_MS - 1), now })
        .mode,
    ).toBe("freeform");
    expect(
      decideDelivery({ author: "staff", createdAt: now, lastInboundAt: ago(WINDOW_MS), now }).mode,
    ).toBe("template");
  });

  it("deja un margen respecto a las 24 h de Meta", () => {
    expect(WINDOW_MS).toBeLessThan(24 * 60 * 60 * 1000);
  });
});

describe("retryDelaySeconds", () => {
  it("crece al doble y se detiene en 5 minutos", () => {
    expect([1, 2, 3, 4].map(retryDelaySeconds)).toEqual([5, 10, 20, 40]);
    expect(retryDelaySeconds(30)).toBe(300);
    expect(retryDelaySeconds(0)).toBe(5);
  });
});

describe("inboundVerdict", () => {
  it("deja pasar hasta el límite, avisa una vez y descarta el resto", () => {
    expect(inboundVerdict(1, 3)).toBe("ok");
    expect(inboundVerdict(3, 3)).toBe("ok");
    expect(inboundVerdict(4, 3)).toBe("warn");
    expect(inboundVerdict(5, 3)).toBe("drop");
    expect(inboundVerdict(500, 3)).toBe("drop");
  });
});
