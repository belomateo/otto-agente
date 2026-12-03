-- 0127_retiro_ultimo_dia_habil.sql — 2/12 (Mateo, revisando charlas): Lucía le prometió a dos clientes (Monchoo,
-- Carolina) que el traje se puede retirar «hasta dos días antes, sin costo extra». Lo sacaba de este fragmento, que
-- choca con lo que pidió Sofía el 2/12: la prueba final y el retiro van el último día hábil antes del evento y nunca
-- antes, porque el traje no está listo. También decía «un día antes del evento», que confunde con eventos en lunes.
-- Solo pisa la versión 11 (la vigente al 2/12): si alguien lo editó desde el panel, no se toca.
update fragmentos
   set texto = 'Primero venís al local con turno: el asesor te muestra modelos, te probás el que más te guste y te toma las medidas. Si lo alquilás, la sastrería lo ajusta a tu medida. El traje se retira (lo pasás a buscar) el último día hábil antes del evento, de lunes a viernes (evento el sábado, el domingo o el lunes → el viernes; si ese día es feriado, el anterior que abre), con una prueba final para ver que esté perfecto. Nunca antes: hasta ese día el traje no está listo, y adelantarlo solo lo puede autorizar el equipo del local. Se devuelve acá mismo el día hábil siguiente al evento: si el evento es el fin de semana, el lunes; si ese día el local está cerrado (un feriado), el primer día siguiente que abre. En total te quedás con el traje 3 días. Devolverlo más tarde lo tiene que confirmar el equipo del local. La tintorería corre por nuestra cuenta.',
       version = version + 1,
       editado_por = 'claude-code 2/12: retiro el último día hábil, nunca antes (Sofía)'
 where id = 'a9f10000-0000-4000-8000-000000000201'
   and version = 11;

-- El 8/12 ya está cerrado en cierres_agenda (1/12), pero en feriados_posibles seguía «sin decidir» y Lucía decía
-- «figura como posible feriado, no te lo puedo asegurar» (Guillermina, 30/11). Lo decide quien cargó el cierre.
update feriados_posibles f
   set local_abierto = false,
       decidido_por = c.creado_por,
       decidido_at = now()
  from cierres_agenda c
 where f.fecha = '2026-12-08'
   and c.fecha = f.fecha
   and f.local_abierto is null;
