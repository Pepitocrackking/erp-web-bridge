const MAX_NAME_LENGTH = 60;

/**
 * Limpia el nombre que escribe un consumidor final por el chat. Ese texto acaba en el pedido que ve el personal y
 * en el ERP, así que solo se admiten letras, números, espacios y «. ' -»: cualquier otro signo (etiquetas, comillas,
 * llaves de plantilla, `;`) lo rechaza en vez de dejarlo pasar «arreglado».
 *
 * Los emojis, los caracteres invisibles (ancho cero, direccionales) y los de control no son un intento de ataque
 * sino algo que WhatsApp mete con frecuencia: se quitan en silencio. Devuelve null si no queda un nombre válido
 * (al menos dos letras, hasta 60 caracteres).
 */
export function cleanConsumerName(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const stripped = raw
    .normalize("NFC")
    .replace(/[\p{C}\p{So}\p{Sk}]/gu, (c) => (/\s/u.test(c) ? " " : ""))
    .replace(/\s+/gu, " ")
    .trim();
  if (stripped.length === 0 || stripped.length > MAX_NAME_LENGTH) return null;
  if (!/^[\p{L}\p{N} .'-]+$/u.test(stripped)) return null;
  if ((stripped.match(/\p{L}/gu) ?? []).length < 2) return null;
  return stripped;
}
