// Resumen del sandbox de Odoo: versión, productos, clientes y presupuestos. Sale con código 1 si no responde.
import { connect, version } from "./rpc.mjs";

try {
  const v = await version();
  const o = await connect();
  const ctx = { active_test: false };
  const n = (model, domain) => o.call(model, "search_count", [domain], { context: ctx });
  console.log(`Odoo ${v.server_version}`);
  console.log(`productos:   ${await n("product.product", [["default_code", "!=", false]])} (activos ${await o.call("product.product", "search_count", [[["default_code", "!=", false]]])})`);
  console.log(`clientes:    ${await n("res.partner", [["customer_rank", ">", 0]])}`);
  console.log(`presupuestos: ${await n("sale.order", [["state", "=", "draft"]])} en borrador, ${await n("sale.order", [["state", "!=", "draft"]])} confirmados o cancelados`);
  console.log(`facturas:    ${await n("account.move", [["move_type", "=", "out_invoice"]])}`);
} catch (e) {
  console.error(`El sandbox de Odoo no responde: ${e.message}`);
  process.exit(1);
}
