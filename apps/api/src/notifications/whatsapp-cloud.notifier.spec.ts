import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { loadConfig, type AppConfig } from "../config";
import { WhatsAppCloudNotifier } from "./whatsapp-cloud.notifier";

interface Seen {
  method?: string;
  url?: string;
  auth?: string;
  body: { template?: { components?: unknown[] } } & Record<string, unknown>;
}

describe("WhatsAppCloudNotifier", () => {
  let server: Server;
  let base: string;
  let seen: Seen[];
  let respond: (req: IncomingMessage, res: ServerResponse) => void;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        seen.push({
          method: req.method,
          url: req.url,
          auth: req.headers.authorization,
          body: JSON.parse(Buffer.concat(chunks).toString() || "{}"),
        });
        respond(req, res);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v21.0`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  beforeEach(() => {
    seen = [];
    respond = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.OK1" }] }));
    };
  });

  const make = (over: Partial<AppConfig["whatsapp"]> = {}) => {
    const config = loadConfig({});
    config.whatsapp = {
      ...config.whatsapp,
      baseUrl: base,
      phoneNumberId: "PN1",
      accessToken: "tok-secreto",
      timeoutMs: 1500,
      ...over,
    };
    return new WhatsAppCloudNotifier(config);
  };
  const msg = {
    to: "+584141234567",
    template: "erp_bridge_pedido_recibido",
    language: "es",
    params: ["A1B2C3D4", "USD 12,30"],
  };
  const fail = (
    status: number,
    code: number,
    message: string,
    headers: Record<string, string> = {},
  ) => {
    respond = (_req, res) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify({ error: { message, code } }));
    };
  };

  it("envía la plantilla con el cuerpo, la ruta y la autorización de la Cloud API", async () => {
    const out = await make().send(msg);
    expect(out).toEqual({ ok: true, providerMessageId: "wamid.OK1" });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      method: "POST",
      url: "/v21.0/PN1/messages",
      auth: "Bearer tok-secreto",
    });
    expect(seen[0]!.body).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "584141234567", // sin el «+»
      type: "template",
      template: {
        name: "erp_bridge_pedido_recibido",
        language: { code: "es" },
        components: [
          {
            type: "body",
            parameters: [
              { type: "text", text: "A1B2C3D4" },
              { type: "text", text: "USD 12,30" },
            ],
          },
        ],
      },
    });
  });

  it("una plantilla sin parámetros no manda componentes", async () => {
    await make().send({ ...msg, params: [] });
    expect(seen[0]!.body.template?.components).toEqual([]);
  });

  it("isConfigured exige el número y el token, y sin ellos no sale ninguna petición", async () => {
    expect(make().isConfigured()).toBe(true);
    for (const over of [{ phoneNumberId: null }, { accessToken: null }]) {
      const n = make(over);
      expect(n.isConfigured()).toBe(false);
      const out = await n.send(msg);
      expect(out).toMatchObject({ ok: false, permanent: false });
    }
    expect(seen).toHaveLength(0);
  });

  it.each([
    [401, 190, "Invalid OAuth access token."],
    [400, 132001, "Template name does not exist in the translation"],
    [400, 131026, "Message undeliverable"],
    [403, 131030, "Recipient phone number not in allowed list"],
  ])(
    "HTTP %d código %d es permanente (reintentar no lo arregla)",
    async (status, code, message) => {
      fail(status, code, message);
      const out = await make().send(msg);
      expect(out).toMatchObject({ ok: false, permanent: true });
      expect((out as { error: string }).error).toContain(`código ${code}`);
      expect((out as { error: string }).error).toContain(message);
    },
  );

  it.each([
    [500, 1, "Internal error"],
    [503, 2, "Service unavailable"],
    [408, 0, "timeout"],
    [429, 130429, "Rate limit hit"],
    [400, 131056, "pair rate limit hit"],
  ])("HTTP %d código %d es transitorio (se reintenta)", async (status, code, message) => {
    fail(status, code, message);
    expect(await make().send(msg)).toMatchObject({ ok: false, permanent: false });
  });

  it("respeta Retry-After cuando el proveedor limita el envío", async () => {
    fail(429, 130429, "Rate limit hit", { "retry-after": "42" });
    expect(await make().send(msg)).toMatchObject({
      ok: false,
      permanent: false,
      retryAfterSeconds: 42,
    });
  });

  it("un 2xx sin id de mensaje no cuenta como enviado", async () => {
    respond = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ messages: [] }));
    };
    expect(await make().send(msg)).toMatchObject({ ok: false, permanent: false });
  });

  it("un cuerpo que no es JSON se juzga por el estado HTTP", async () => {
    respond = (_req, res) => {
      res.writeHead(502);
      res.end("<html>bad gateway</html>");
    };
    expect(await make().send(msg)).toMatchObject({ ok: false, permanent: false });
    respond = (_req, res) => {
      res.writeHead(404);
      res.end("nope");
    };
    expect(await make().send(msg)).toMatchObject({ ok: false, permanent: true });
  });

  it("la red caída o el tiempo agotado son transitorios y el error no revela el token", async () => {
    const down = await make({ baseUrl: "http://127.0.0.1:1/v21.0" }).send(msg);
    expect(down).toMatchObject({ ok: false, permanent: false });
    expect(JSON.stringify(down)).not.toContain("tok-secreto");

    respond = () => {
      /* no responde nunca */
    };
    const slow = await make({ timeoutMs: 200 }).send(msg);
    expect(slow).toMatchObject({ ok: false, permanent: false });
    expect(JSON.stringify(slow)).not.toContain("tok-secreto");
  });
});
