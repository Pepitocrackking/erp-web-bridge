# Odoo: conectar el agente a un Odoo

El agente lee el catálogo y los clientes de **Odoo Community 17** por JSON-RPC y deja los pedidos web como
**presupuestos en borrador** (`sale.order` en `draft`). Nunca los confirma, ni factura, ni toca otra cosa.
Con `erp.type: odoo` en `agent.yaml` se usa en lugar de Saint; la nube, el panel y el catálogo no cambian.

## Qué hace

| Dirección | Qué | Cómo |
|---|---|---|
| Odoo → nube | Productos (`product.product`): referencia interna → SKU, nombre, categoría, precio de venta, cantidad a mano, activo | `search_read` paginado (500 por petición), también los archivados |
| Odoo → nube | Clientes (`res.partner` con `customer_rank > 0`): referencia → código, RIF (`vat`), límite de crédito, total a cobrar (`credit`) | ídem |
| Nube → Odoo | Pedido web → un `sale.order` en borrador con sus renglones (`order_line`) | un solo `create`; el id del pedido web va en «Referencia del cliente» (`client_order_ref`) |

La sincronización diferencial (hash), la cola `outbox`, el servicio de Windows y la actualización automática son
los mismos que con Saint: el adaptador solo cambia de dónde salen los datos.

## Probarlo en local (sandbox)

```
bash scripts/odoo-sandbox.sh up      # (o powershell -File scripts\odoo-sandbox.ps1 up)
```

Levanta PostgreSQL y Odoo 17 en Docker (perfil `odoo` del `docker-compose.yml`), crea la base `ODOO_DEMO` con los
módulos Ventas, Inventario y Facturación (sin datos de demostración; la primera vez tarda ~3 min) y carga **los mismos
datos que el sandbox de Saint**: 311 productos (297 activos) en 10 categorías, con sus existencias, y 48 clientes (2
archivados) con su límite de crédito y su saldo (una factura publicada por cliente). También crea el usuario
restringido del agente.

- Odoo: http://localhost:18069 (`admin` / `admin`). Agente: `erp_agent` / `agent_demo_2026`. **Solo desarrollo.**
- `status` muestra los conteos; `seed` recarga lo que falte (idempotente); `reset` borra la base y la deja como al
  principio; `down` detiene los contenedores y conserva los datos.
- Variables (opcionales, ver `.env.example`): `ODOO_HOST_PORT`, `ODOO_DB_PASSWORD`.

Un agente de ejemplo contra el sandbox:

```yaml
api: { url: http://localhost:3001, api_key: <la clave de tu organización> }
erp:
  type: odoo
  odoo:
    url: http://localhost:18069
    database: ODOO_DEMO
    login: erp_agent
    password: agent_demo_2026
    mapping_file: ../../infra/odoo-sandbox/mapping.odoo.yaml
```

## Conectarlo a un Odoo real

1. **Versión.** Probado con Odoo 17.0 Community. El agente usa el endpoint `/jsonrpc`, que Odoo ha anunciado que
   retirará en una versión futura (a partir de Odoo 20 el reemplazo es la API JSON-2); con otra versión hay que
   revisar `mapping.odoo.yaml` y volver a correr las pruebas del sandbox.
2. **Moneda.** La moneda de la compañía de Odoo debe ser **USD**: el puente asume que precios y límites están en
   dólares y calcula los Bs en la nube con la tasa BCV. Con otra moneda base los importes serían incorrectos.
3. **Usuario del agente.** Crea un usuario **interno** (no un administrador) que pertenezca solo a:
   - un grupo propio («ERP Bridge Agent») con permiso de **leer, crear y modificar** `sale.order` y
     `sale.order.line`, **sin borrar**;
   - «Show Accounting Features - Readonly» (`account.group_account_readonly`), que Odoo exige para **leer** el campo
     `credit` del cliente (no da permiso de escritura).

   `infra/odoo-sandbox/tools/seed.mjs` (`ensureAgentUser`) lo hace por JSON-RPC y sirve de receta. **No** uses
   «Ventas / Usuario», «Ventas / Administrador» ni «Ajustes»: dan permisos de escritura sobre entregas y otros
   modelos y el agente lo detecta (ver abajo).
4. **Mapeo.** Copia `infra/odoo-sandbox/mapping.odoo.yaml` y ajusta lo que difiera (campos personalizados, otro
   dominio de clientes, otra referencia). Se cambia el archivo, no el agente.
5. **Secretos.** La contraseña o la clave API del usuario va en `erp.odoo.password` o, mejor, en la variable
   `ERP_AGENT_ODOO_PASSWORD`. La URL debe ser https (http solo se admite hacia localhost).

## Cero riesgo contable (tres capas)

1. **Lista blanca en el cliente** (`internal/erp/odoo/guard.go`): solo salen lecturas (`search_read`, `search`,
   `search_count`, `read`, `fields_get`, `check_access_rights`) y **un** `create` sobre `sale.order`, con campos y
   renglones acotados y sin `state`. No hay camino hacia `write`, `unlink`, `action_confirm`, `action_post`, `copy`
   ni métodos privados: se rechazan antes de salir por la red.
2. **El propio Odoo.** El usuario del agente no puede escribir en facturas, pagos, contactos, productos, inventario,
   usuarios ni ajustes, ni borrar presupuestos. Se comprueba **en vivo** con `check_access_rights` sobre
   `protected_models` del mapeo: si el usuario puede crear, modificar o borrar en alguno (o borrar presupuestos), el
   agente **se niega a procesar pedidos**, lo dice en el registro («pedidos detenidos») y el motivo llega al panel. La
   sincronización del catálogo sigue. Un modelo cuyo módulo no está instalado no cuenta.
3. **Pruebas** (`go test ./internal/erp/odoo`, con el sandbox arriba y `ODOO_TEST_URL`): la lista blanca rechaza 21
   variantes de llamadas vedadas; contra Odoo real, el usuario del agente es rechazado al escribir en contactos,
   productos, facturas, inventario y usuarios, no puede borrar su presupuesto y un administrador o un vendedor
   normal no pasan la verificación.

## Idempotencia y rechazos

- Antes de crear se busca un presupuesto con ese `client_order_ref`: si existe, se devuelve su número (`S00001`) y no
  se escribe nada. Cubre el reintento tras perder la confirmación y un `create` cuya respuesta se perdió por la red.
- Se rechaza de forma **permanente** (el pedido pasa a `error` y el personal lo reintenta desde el panel) si el
  cliente no existe, está archivado o su código está repetido, o si un SKU no existe, está archivado o está repetido
  (varias variantes con la misma referencia), y si Odoo responde `UserError`, `ValidationError` o `MissingError`.
  Cualquier otro fallo (red, Odoo caído, permisos) es transitorio y se reintenta en el ciclo siguiente.
- El precio de cada renglón lo fija la API del puente (lista del cliente y tramos): el agente lo envía en
  `price_unit` y Odoo lo respeta. Los productos del sandbox no llevan impuestos; si los tuyos sí, Odoo sumará el IVA
  al total del presupuesto (el total web es neto).

## Límites conocidos

- Las existencias son `qty_available` (todas las ubicaciones internas de la compañía): no hay detalle por almacén.
- Una instalación **multicompañía** necesita que el usuario del agente tenga una sola compañía activa; no está
  probado con varias.
- Las listas de precios de Odoo (`product.pricelist`) no se sincronizan: los precios por lista y tramos se
  gestionan en el panel del puente (Fase 10).
- Dos agentes escribiendo a la vez podrían duplicar un presupuesto (Odoo no tiene índice único en
  `client_order_ref`): hay un solo agente por organización.
- Los presupuestos que crea el agente quedan visibles para quien tenga acceso a ventas; el agente no los asigna a
  un vendedor ni a un equipo de ventas.
