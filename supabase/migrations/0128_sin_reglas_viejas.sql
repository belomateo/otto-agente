-- 0128_sin_reglas_viejas.sql — 4/12 (Mateo): «la última regla que te pasé es la vigente»; lo que la contradice se
-- borra o se reescribe, no se suma encima. Cada update toca solo el texto viejo (si ya no está, no hace nada).

-- Evento hoy o mañana: desde el 17/11 (0123) se le dice que se acerque al local por orden de llegada; ya no se pasa
-- el teléfono.
update fragmentos
   set texto = replace(texto,
         'Si el evento es hoy o mañana, se resuelve directo con el local: te pasamos su teléfono para que lo coordines con ellos.',
         'Si el evento es hoy o mañana, conviene acercarse cuanto antes al local: se atiende por orden de llegada.'),
       version = version + 1,
       editado_por = 'claude-code 4/12: evento hoy o mañana → al local, sin teléfono (Mateo)'
 where id = 'a9f10000-0000-4000-8000-000000000701'
   and texto like '%te pasamos su teléfono para que lo coordines con ellos.%';

-- Prueba final: desde el 4/12 (Sofía) no se cambia ni de horario, no solo «no se adelanta».
update fragmentos
   set texto = replace(texto,
         'Nunca antes: hasta ese día el traje no está listo, y adelantarlo solo lo puede autorizar el equipo del local.',
         'No se cambia de día ni de horario: el traje queda listo para ese turno, y cualquier cambio lo autoriza el equipo del local.'),
       version = version + 1,
       editado_por = 'claude-code 4/12: la prueba final no se cambia (Sofía)'
 where id = 'a9f10000-0000-4000-8000-000000000201'
   and texto like '%adelantarlo solo lo puede autorizar el equipo del local.%';

-- Un solo teléfono del local: el último que pasó Mateo (0126, mensaje de reclamo).
update contexto_agente
   set valor = replace(valor, '+54 9 341 239 2502', '+54 9 341 253-5409'),
       version = version + 1,
       editado_por = 'claude-code 4/12: un solo teléfono del local (Mateo)'
 where clave = 'texto_devolucion_tardia'
   and valor like '%+54 9 341 239 2502%';
