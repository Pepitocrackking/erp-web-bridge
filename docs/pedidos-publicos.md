# Pedidos públicos: pedir sin cuenta, por cédula o RIF

Para quien atiende la tienda. Qué es, cómo se activa, qué ve la cajera y qué protecciones lleva.

## Qué es

Hoy un cliente le escribe al vendedor por WhatsApp, el vendedor teclea el pedido en Saint y la cajera lo cobra y lo
factura. Con los pedidos públicos el cliente **arma el pedido solo**, en una página de la tienda, y le llega a la cajera
como un **borrador** en Saint, sin que nadie lo teclee.

- **No cobra nada.** Es una reserva: la persona pasa por la tienda, paga y retira. No hay tarjetas ni pagos en línea y
  no se valida crédito.
- **No hace falta crear una cuenta.** La persona se identifica con su **cédula o RIF**, su nombre, su apellido y su
  teléfono.
- **La tienda decide.** Viene apagado; lo enciende el administrador.
- **Sigue siendo un borrador.** Como todo lo que viene de la web, nunca se escribe en facturas ni en cuentas por cobrar:
  la cajera lo revisa y lo factura como siempre.

## Cómo se activa (administrador)

1. En el ERP debe existir un cliente «**CONSUMIDOR FINAL**» (el de siempre, el que usan para ventas de mostrador). A él van
   los pedidos de quien no es cliente. Llega a la nube con la sincronización de clientes del agente.
2. En el panel: **Pedidos públicos**. Marca «Recibir pedidos por la página pública», elige ese cliente y, si quieres,
   escribe el WhatsApp de la tienda (sale como botón «¿Necesitas ayuda?»).
3. Guarda. Aparecen el **enlace** (`https://…/pedir/<tu-tienda>`), un botón para copiarlo y un **código QR** para
   imprimirlo y pegarlo en el mostrador o mandarlo por WhatsApp.

Para apagarlo, desmarca la casilla: la página deja de existir (responde «esta tienda no recibe pedidos por la web»).

## Cómo pide el cliente

1. Abre el enlace (o escanea el QR) en su teléfono. No inicia sesión.
2. Busca productos, filtra por categoría o «solo disponibles», y los **agrega** con la cantidad que quiere. Ve el precio
   en dólares y en bolívares con la tasa del día.
3. En **Mi pedido** revisa el total, escribe su cédula o RIF, nombre, apellido y teléfono (y una nota si quiere) y toca
   **Hacer pedido**.
4. Ve «**Pedido recibido**» con un **número** y el aviso «paga y retira tu pedido en la tienda».

Si se le va la señal justo al enviar, puede volver a tocar el botón: el pedido **no se duplica**.

## Qué ve la cajera

- El pedido aparece en el panel y llega a Saint como **borrador** (estado `B`) en el siguiente ciclo del agente. Si la
  tienda tiene los avisos por WhatsApp encendidos, también le llega el aviso de pedido nuevo.
- En las **Notas** del pedido de Saint queda todo lo que necesita para atender a la persona:

  ```
  Pedido web · María José Pérez · V12345678 · +584121234567 · Paga en la tienda · Nota: paso a las 4
  ```

- **¿A nombre de quién queda?**
  - Si la cédula o RIF es de un **cliente activo** de Saint, el borrador queda a nombre de ese cliente.
  - Si no existe (o hay dos clientes con la misma cédula), queda a nombre del **CONSUMIDOR FINAL**, con el nombre, la
    cédula y el teléfono en las notas. No se crea ni se modifica ningún cliente en Saint.
- **El precio es el mismo para todos**: el de la lista del cliente CONSUMIDOR FINAL. Que alguien sepa la cédula de un
  cliente mayorista no le da el precio de mayorista; los clientes con cuenta siguen usando su acceso de comprador.
- En la lista de pedidos del panel se ve el **canal** («Pedido público», «WhatsApp», «Tomado por el vendedor»), el nombre,
  la **cédula parcial** (`V-••••5678`) y el teléfono. La cédula entera solo está en las notas del borrador de Saint.

## Qué se le muestra a quien pide (y qué no)

Quien manda una cédula **nunca** ve datos del cliente de Saint al que corresponde: ni su nombre, ni su código, ni su
crédito, ni sus precios. La respuesta es idéntica si la cédula es de un cliente o no, y los mensajes de error no dicen si
un documento existe. Por eso la página pide **siempre** nombre, apellido y teléfono.

No importa que alguien pida a nombre de otro: el pedido solo reserva productos, y quien los retira es quien paga.

## Respaldo: el vendedor pide por el cliente

Si el cliente prefiere seguir escribiéndole al vendedor (o no tiene teléfono a mano), el vendedor entra al panel y usa
**Pedir por un cliente**:

1. Busca al cliente por cédula, RIF, nombre o código.
2. Agrega productos; los precios son los de **la lista de ese cliente** y el total se calcula al momento.
3. Escribe una nota para la cajera si hace falta y toca **Crear pedido**.

Entra igual que los demás: borrador en Saint, sin validar crédito, anotando quién lo tomó. Si el cliente no existe, la
pantalla sugiere la página pública. Pueden hacerlo el dueño, los administradores y el personal; un comprador no.

## Protecciones contra el abuso

| Qué | Cómo se frena |
|---|---|
| Muchos pedidos desde un mismo lugar | Límite por IP: 20 pedidos por minuto y 120 consultas de catálogo. |
| Pedir a nombre de otro en masa | Límite por **cédula** (6 por hora), por **teléfono** (10 por hora) y por **tienda** (300 por hora). Se cuentan en la base con claves cifradas: la cédula y el teléfono no se guardan en claro. Al pasarse, «Demasiados pedidos. Intenta más tarde» y el tiempo de espera. |
| Robots | Un campo oculto que las personas no ven: si se llena, el robot recibe «pedido recibido» y no se crea nada. |
| Probar cédulas para saber quién es cliente | Misma respuesta para todas; los límites cortan el intento. |
| Pedidos gigantes | Máximo 60 productos distintos y 10.000 unidades por producto; el cuerpo no puede pasar de 16 KB. |
| Datos inválidos | Cédula (`V`, `E`, `J`, `G`, `P` o `C` y 5 a 9 dígitos), teléfono venezolano (`0412-…`, `+58 …`) y nombres solo con letras. |
| Registros | El registro de la API solo dice «pedido público <número> de <tienda>: N líneas»; no lleva cédula, teléfono ni nombre. |

Los límites se ajustan con `PUBLIC_ORDER_WINDOW_MINUTES`, `PUBLIC_ORDER_DOC_LIMIT`, `PUBLIC_ORDER_PHONE_LIMIT` y
`PUBLIC_ORDER_ORG_LIMIT` (ver `.env.example`).

## Para quien despliega

1. Aplicar las migraciones `20261202000100_public_orders.sql` y `20261202000200_staff_orders.sql`.
2. **Mismo secreto en la API y en la web**: `WEB_FORWARD_SECRET` (32 caracteres o más). Sin él todo funciona, pero como la
   página llama a la API desde su servidor, **todos los visitantes de una tienda comparten un solo cupo por IP**. Con él,
   la web le dice a la API de qué IP viene cada visitante y el cupo es por persona. Solo se acepta en `/v1/public/*`.
3. Redesplegar la API y la web.

Generar el secreto sin mostrarlo: ver [docs/secrets.md](secrets.md).

## Lo que no hace (todavía)

- **No valida existencias** al pedir: el pedido es una reserva y la cajera confirma al preparar. La página muestra
  «Disponible», «Quedan N» o «Agotado» como guía.
- **No cobra** ni valida crédito.
- **Un RIF personal con dígito verificador** (`V-12345678-5`) no coincide con la cédula `V-12345678`: se toma como persona
  nueva y va al consumidor final. No se adivina.
- La **repetición de «último pedido»** y la identificación por cédula **en el bot de WhatsApp** quedan para cuando Meta
  libere la cuenta (ver el ROADMAP).
