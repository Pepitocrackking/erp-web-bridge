// Primero de todo: debe correr antes de que se defina cualquier esquema (ver zod-env.ts).
import "./zod-env";
import { z } from "zod";

export * from "./contracts";

/** Contrato de humo del endpoint GET /health. */
export const healthSchema = z.object({
  status: z.literal("ok"),
});

export type Health = z.infer<typeof healthSchema>;

export * from "./money";
export * from "./pricing";
export * from "./agent-release";
export * from "./notifications";
export * from "./whatsapp-bot";
export * from "./public-orders";
