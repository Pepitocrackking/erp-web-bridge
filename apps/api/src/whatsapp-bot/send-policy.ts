/**
 * Reglas de envío del bot, sin base de datos ni red: qué se manda y cuándo se desiste.
 *
 * WhatsApp solo deja escribir con texto libre (y botones o listas) durante las 24 h siguientes al último mensaje del
 * cliente. Fuera de esa ventana solo se admite una plantilla aprobada. Dos autores, dos reglas:
 *  - El bot contesta a un mensaje que acaba de llegar. Si no pudo salir enseguida, esa respuesta (un menú, una
 *    pregunta) deja de tener sentido: caduca en vez de llegarle al cliente horas después, desordenada.
 *  - Una persona de la tienda puede escribir cuando quiera; si la ventana ya cerró, sale la plantilla de reapertura y
 *    el cliente decide si responde.
 */

export type Author = "bot" | "staff";

/** 24 h de Meta menos un margen: un mensaje que sale justo en el límite podría rechazarse. */
export const WINDOW_MS = 24 * 60 * 60 * 1000 - 5 * 60 * 1000;
/** Una respuesta del bot que no salió en este tiempo caduca. */
export const BOT_TTL_MS = 15 * 60 * 1000;

export type Delivery =
  { mode: "freeform" } | { mode: "template" } | { mode: "expire"; reason: string };

export function decideDelivery(input: {
  author: Author;
  /** Cuándo se encoló la respuesta. */
  createdAt: Date;
  /** Último mensaje del cliente, o null si nunca escribió. */
  lastInboundAt: Date | null;
  now: Date;
}): Delivery {
  const { author, createdAt, lastInboundAt, now } = input;
  const inWindow = lastInboundAt !== null && now.getTime() - lastInboundAt.getTime() < WINDOW_MS;
  if (author === "bot") {
    if (now.getTime() - createdAt.getTime() > BOT_TTL_MS) {
      return { mode: "expire", reason: "La respuesta del bot tardó demasiado en salir y caducó" };
    }
    // Siempre contesta a un mensaje del cliente, así que la ventana está abierta; si no lo está, no se envía.
    return inWindow
      ? { mode: "freeform" }
      : {
          mode: "expire",
          reason: "La ventana de 24 h está cerrada y el bot no reabre conversaciones",
        };
  }
  return inWindow ? { mode: "freeform" } : { mode: "template" };
}

/** Espera antes del intento número `attempts` (1 = ya se intentó una vez): 5 s, 10 s, 20 s… hasta 5 min. */
export function retryDelaySeconds(attempts: number): number {
  return Math.min(300, 5 * 2 ** Math.max(0, attempts - 1));
}

/**
 * Anti-abuso por teléfono. Entrantes: a partir del mensaje número `limit + 1` dentro de la ventana, el bot ya no
 * conversa; el primero que se pasa recibe UN aviso y los siguientes se descartan sin respuesta (contestar a cada uno
 * sería el abuso mismo).
 */
export function inboundVerdict(countInWindow: number, limit: number): "ok" | "warn" | "drop" {
  if (countInWindow <= limit) return "ok";
  return countInWindow === limit + 1 ? "warn" : "drop";
}
