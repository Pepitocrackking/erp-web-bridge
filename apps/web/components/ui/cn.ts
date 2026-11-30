import { clsx, type ClassValue } from "clsx";

/** Une clases condicionales: `cn("a", cond && "b", className)`. */
export function cn(...inputs: ClassValue[]): string {
  return clsx(inputs);
}
