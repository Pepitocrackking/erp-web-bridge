// Carga el sandbox de Odoo con los MISMOS datos que el de Saint (catalog.mjs: 311 productos, 48 clientes)
// y crea el usuario restringido del agente. Idempotente: si ya hay productos no vuelve a cargarlos.
//
//   node infra/odoo-sandbox/tools/seed.mjs            carga lo que falte (espera a que Odoo responda)
//   ODOO_URL=http://localhost:18069 node ...           otra dirección
//
// Credenciales del sandbox (solo desarrollo): admin / admin y erp_agent / agent_demo_2026.
import { clients, products } from "../../saint-sandbox/tools/catalog.mjs";
import { connect, waitReady } from "./rpc.mjs";

export const AGENT_LOGIN = "erp_agent";
export const AGENT_PASSWORD = process.env.ODOO_AGENT_PASSWORD ?? "agent_demo_2026";
const CHUNK = 100;

const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

async function ref(o, mod, name) {
  return (await o.call("ir.model.data", "check_object_reference", [mod, name]))[1];
}

/** Datos: categorías, productos con existencias, clientes con límite de crédito y saldo (facturas). */
async function seedData(o) {
  const have = await o.call("product.product", "search_count", [[["default_code", "!=", false]]], { context: { active_test: false } });
  if (have > 0) {
    console.log(`[odoo-seed] ya hay ${have} productos con referencia: no se vuelve a cargar el catálogo`);
    return;
  }

  // Categorías (la descripción de Saint es el nombre).
  const catNames = [...new Set(products.map((p) => p.cod))];
  const { CATEGORIES } = await import("../../saint-sandbox/tools/catalog.mjs");
  const catId = {};
  for (const cod of catNames) {
    const name = CATEGORIES.find((c) => c[0] === cod)[1];
    catId[cod] = await o.call("product.category", "create", [{ name }]);
  }

  // Productos: almacenables, sin impuestos (el borrador no debe sumar IVA al total web), precio de venta = Precio1.
  const ids = [];
  for (const part of chunks(products, CHUNK)) {
    const created = await o.call("product.product", "create", [
      part.map((p) => ({
        name: p.desc,
        default_code: p.code,
        categ_id: catId[p.cod],
        list_price: p.p1,
        standard_price: p.cost,
        detailed_type: "product",
        sale_ok: true,
        taxes_id: [[6, 0, []]],
        active: Boolean(p.active),
      })),
    ]);
    ids.push(...created);
  }
  console.log(`[odoo-seed] ${ids.length} productos`);

  // Existencias: una sola ubicación (WH/Stock) con el total de los 3 depósitos de Saint.
  const loc = await ref(o, "stock", "stock_location_stock");
  const quants = [];
  products.forEach((p, i) => {
    const total = p.stock.reduce((a, b) => a + b, 0);
    if (p.active && total > 0) quants.push({ product_id: ids[i], location_id: loc, inventory_quantity: total });
  });
  const ctx = { inventory_mode: true };
  const qids = [];
  for (const part of chunks(quants, CHUNK)) qids.push(...(await o.call("stock.quant", "create", [part], { context: ctx })));
  for (const part of chunks(qids, CHUNK)) await o.call("stock.quant", "action_apply_inventory", [part], { context: ctx });
  console.log(`[odoo-seed] ${qids.length} existencias aplicadas`);

  // Clientes: ref = código de Saint, vat = RIF, límite de crédito, saldo = una factura publicada.
  const pids = [];
  for (const part of chunks(clients, CHUNK)) {
    pids.push(
      ...(await o.call("res.partner", "create", [
        part.map((c) => ({
          name: c.desc,
          ref: c.code,
          vat: c.rif,
          company_type: "company",
          customer_rank: 1,
          use_partner_credit_limit: true,
          credit_limit: c.limit,
        })),
      ])),
    );
  }
  const moves = await o.call("account.move", "create", [
    clients.map((c, i) => ({
      move_type: "out_invoice",
      partner_id: pids[i],
      invoice_date: "2026-11-01",
      invoice_line_ids: [[0, 0, { name: "Saldo inicial del sandbox", quantity: 1, price_unit: c.saldo, tax_ids: [[6, 0, []]] }]],
    })),
  ]);
  await o.call("account.move", "action_post", [moves]);
  // Los inactivos de Saint quedan archivados en Odoo.
  const inactive = pids.filter((_, i) => !clients[i].active);
  if (inactive.length) await o.call("res.partner", "write", [inactive, { active: false }]);
  console.log(`[odoo-seed] ${pids.length} clientes (${inactive.length} archivados) con su saldo`);
}

/**
 * Usuario del agente: usuario interno + grupo propio «ERP Bridge Agent» (leer y crear presupuestos, sin borrar)
 * + «Show Accounting Features - Readonly» (solo para LEER el saldo del cliente). No puede escribir en facturas,
 * productos, clientes ni inventario: lo comprueba `VerifyWriteIsolation` del agente.
 */
async function ensureAgentUser(o) {
  let gid = (await o.call("res.groups", "search", [[["name", "=", "ERP Bridge Agent"]]]))[0];
  if (!gid) {
    gid = await o.call("res.groups", "create", [{ name: "ERP Bridge Agent", comment: "Agente del puente ERP-Web: lee el catálogo y solo crea presupuestos." }]);
    for (const m of ["sale.order", "sale.order.line"]) {
      const [model] = await o.call("ir.model", "search", [[["model", "=", m]]]);
      await o.call("ir.model.access", "create", [
        { name: `erp_bridge_agent ${m}`, model_id: model, group_id: gid, perm_read: true, perm_write: true, perm_create: true, perm_unlink: false },
      ]);
    }
  }
  const groups = [gid, await ref(o, "base", "group_user"), await ref(o, "account", "group_account_readonly")];
  const found = (await o.call("res.users", "search", [[["login", "=", AGENT_LOGIN]]], { context: { active_test: false } }))[0];
  if (found) {
    await o.call("res.users", "write", [[found], { groups_id: [[6, 0, groups]], password: AGENT_PASSWORD, active: true }]);
  } else {
    await o.call("res.users", "create", [{ name: "ERP Bridge Agent", login: AGENT_LOGIN, password: AGENT_PASSWORD, groups_id: [[6, 0, groups]] }]);
  }
  console.log(`[odoo-seed] usuario ${AGENT_LOGIN} listo`);
}

await waitReady();
const admin = await connect();
await seedData(admin);
await ensureAgentUser(admin);
console.log("[odoo-seed] listo");
