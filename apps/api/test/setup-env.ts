// Las pruebas lanzan ráfagas de peticiones desde 127.0.0.1 (p. ej. 160 confirmaciones simultáneas).
// Con los límites reales se llevarían 429, así que aquí se suben. Las pruebas de rate limiting
// (rate-limit.int.spec.ts) fijan sus propios límites antes de crear la aplicación.
process.env.RATE_LIMIT_DEFAULT = "1000000";
process.env.RATE_LIMIT_SYNC = "1000000";
process.env.RATE_LIMIT_STRICT = "1000000";
process.env.PUBLIC_ORDER_DOC_LIMIT = "1000000"; // los límites por cédula, teléfono y tienda se prueban aparte
process.env.PUBLIC_ORDER_PHONE_LIMIT = "1000000";
process.env.PUBLIC_ORDER_ORG_LIMIT = "1000000";
process.env.WHATSAPP_BOT_INLINE = "false"; // el bot contesta cuando la prueba lo pide
process.env.WHATSAPP_SCHEDULER = "false"; // las pruebas invocan el servicio a mano
process.env.BCV_SCHEDULER = "false"; // las pruebas no consultan fuentes externas ni dejan temporizadores
