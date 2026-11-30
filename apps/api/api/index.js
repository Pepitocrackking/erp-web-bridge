/* eslint-disable @typescript-eslint/no-require-imports -- función de Vercel en CommonJS */
// Punto de entrada de la función de Vercel. La API se compila antes con `tsc` (build de Vercel):
// así los decoradores y su metadata de Nest salen del mismo compilador que en Docker y en local.
module.exports = require("../dist/serverless").handler;
