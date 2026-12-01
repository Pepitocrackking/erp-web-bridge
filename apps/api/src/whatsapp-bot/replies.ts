import type { BlockedReason } from "./contacts.service";

/**
 * Textos fijos del bot para quien aún no puede pedir. Tono cercano de «tú», frases cortas y una sola cosa por
 * mensaje: mucha gente que escribe sabe poco de tecnología. Son texto plano; el motor de conversación (18.3) los
 * envuelve en botones cuando conviene.
 */

interface Store {
  name: string;
  slug: string;
}

export function unknownReply(opts: {
  store: Store;
  canRegister: boolean;
  registerUrl: string | null;
}): string {
  if (opts.canRegister) {
    return (
      `¡Hola! 👋 Soy el asistente de pedidos de ${opts.store.name}.\n\n` +
      `Para empezar, escríbeme tu nombre (por ejemplo: Ana Pérez).`
    );
  }
  const how = opts.registerUrl
    ? `Para pedir por aquí, regístrate en ${opts.registerUrl}/registro y la tienda te dará acceso.`
    : `Para pedir por aquí, pídele a la tienda que te registre.`;
  return `Hola 👋 Este número todavía no está registrado en ${opts.store.name}.\n\n${how}`;
}

export function invalidNameReply(): string {
  return "No pude leer tu nombre 🙈. Escríbelo con letras, por ejemplo: Ana Pérez.";
}

export function welcomeConsumerReply(opts: { store: Store; name: string }): string {
  return (
    `¡Listo, ${opts.name}! 🎉 Ya puedes hacer tu pedido en ${opts.store.name}.\n\n` +
    `Reservas tus productos por aquí y pagas en la tienda cuando pases a retirarlos.`
  );
}

export function blockedReply(opts: {
  store: Store;
  reason: BlockedReason;
  registerUrl: string | null;
}): string {
  switch (opts.reason) {
    case "inactive_customer":
      return `Tu cuenta en ${opts.store.name} está inactiva por ahora. Escríbele a la tienda y una persona te ayuda.`;
    case "ambiguous_phone":
      return `Tu número aparece en más de una cuenta de ${opts.store.name}, así que no puedo saber cuál usar. Una persona de la tienda lo revisa y te escribe.`;
    case "consumers_disabled":
      return `${opts.store.name} ya no recibe pedidos de público general por aquí. Habla con la tienda y una persona te ayuda${opts.registerUrl ? `, o regístrate en ${opts.registerUrl}/registro` : ""}.`;
  }
}

/** Se manda UNA vez cuando alguien escribe demasiado seguido (anti-abuso); lo que siga se descarta sin respuesta. */
export function rateLimitReply(): string {
  return "Estás escribiendo muy rápido 😅. Espera unos minutos y vuelve a escribirme, así te atiendo mejor.";
}
