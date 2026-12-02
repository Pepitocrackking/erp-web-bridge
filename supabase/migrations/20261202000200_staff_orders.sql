-- Fase 22.4: pedidos que toma el personal a nombre de un cliente (respaldo del pedido público).
--
-- Una persona de la tienda (vendedor) hace el pedido por el cliente desde el panel. Entra como cualquier otro pedido
-- (borrador hacia el ERP, sin validar crédito: la cajera cobra al retirarlo), con su propio canal y con quién lo tomó.

ALTER TABLE public.web_orders DROP CONSTRAINT web_orders_channel_check;
ALTER TABLE public.web_orders
  ADD CONSTRAINT web_orders_channel_check CHECK (channel IN ('web', 'whatsapp', 'web_public', 'staff')),
  -- Quién tomó el pedido (solo canal `staff`). Si se borra el usuario, el pedido queda.
  ADD COLUMN created_by UUID REFERENCES auth.users (id) ON DELETE SET NULL,
  ADD CONSTRAINT web_orders_created_by_check CHECK (created_by IS NULL OR channel = 'staff');
