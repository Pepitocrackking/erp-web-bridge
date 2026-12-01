import { z } from "zod";

/**
 * Zod 4 compila cada esquema con `new Function` (más rápido) y, para saber si puede, lo prueba con `Function("")` al
 * CONSTRUIR cada `z.object`. Con una CSP sin `unsafe-eval` esa prueba no rompe nada, pero el navegador la registra como
 * infracción (y la envía a /csp-report) en cada página.
 *
 * Por eso, en el navegador, se le dice a Zod que ni lo intente. Tiene que ejecutarse ANTES de definir ningún esquema:
 * `index.ts` importa este archivo el primero. En Node (la API, sin CSP) no se toca: sigue con la compilación rápida.
 */
if (typeof window !== "undefined") {
  z.config({ jitless: true });
}
