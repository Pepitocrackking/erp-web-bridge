import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AppModule } from "./app.module";
import { loadConfig } from "./config";
import { configureApp, setupDocs } from "./setup";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/**
 * La aplicación se crea una vez por instancia de la función y se reutiliza entre peticiones
 * (arranque en frío una sola vez). Si el arranque falla, se descarta la promesa para que la
 * siguiente petición lo reintente en vez de quedarse con un error guardado.
 */
let ready: Promise<Handler> | null = null;

async function createHandler(): Promise<Handler> {
  const config = loadConfig();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    // El webhook de WhatsApp se firma sobre los bytes exactos: hace falta el cuerpo crudo (`req.rawBody`).
    rawBody: true,
    // En una función los registros de arranque de Nest son ruido en cada arranque en frío.
    logger: ["error", "warn"],
  });
  configureApp(app, config);
  setupDocs(app, config);
  await app.init(); // sin listen(): Vercel entrega las peticiones al handler
  return app.getHttpAdapter().getInstance() as Handler;
}

/** Punto de entrada de la función de Vercel (`api/index.js`). */
export async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  ready ??= createHandler().catch((err: unknown) => {
    ready = null;
    throw err;
  });
  const app = await ready;
  app(req, res);
}
