-- 0126_reclamo_con_telefono.sql — 2/12 (audios de Sofía, texto final de Mateo): ante un reclamo o un cliente
-- enojado, Lucía pide disculpas, aclara que es un agente de IA que solo da turnos y le pasa el teléfono del
-- local para lo urgente. La charla igual queda en manos del equipo, como antes.
-- El descuento usaba el mismo texto: se copia el que está vigente a su propia clave antes de cambiar el de
-- reclamo, así lo que ve un cliente que pide descuento no cambia. Idempotente.

insert into contexto_agente (clave, valor)
select 'texto_derivacion_descuento', valor from contexto_agente where clave = 'texto_derivacion_reclamo'
on conflict (clave) do nothing;

insert into contexto_agente (clave, valor)
values ('texto_derivacion_descuento', 'Te leo. Esto lo sigue alguien del local: en un rato te escriben.')
on conflict (clave) do nothing;

insert into contexto_agente (clave, valor)
values ('texto_derivacion_reclamo', 'Disculpá las molestias, lo vamos a solucionar lo más pronto posible. Soy un agente de IA y solo doy turnos: por cualquier cuestión urgente, llamá al local al +54 9 341 253-5409.')
on conflict (clave) do update set valor = excluded.valor;
