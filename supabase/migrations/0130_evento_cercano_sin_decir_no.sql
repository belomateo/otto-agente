-- 0130_evento_cercano_sin_decir_no.sql — 5/12: el texto de 0129 decía «no te podemos asegurar». Los textos fijos van
-- sin la palabra «no» (regla de la casa: nunca decir que no a secas; tests/herramientas/inminente.test.ts lo revisa).
-- Mismo sentido: «aunque sin poder asegurarte». Cada update toca solo el texto de 0129.

update contexto_agente
   set valor = replace(valor, 'El equipo va a hacer todo lo posible, pero no te podemos asegurar que haya',
                              'El equipo va a hacer todo lo posible, aunque sin poder asegurarte que haya'),
       version = version + 1,
       editado_por = 'claude-code 5/12: evento cercano sin la palabra «no»'
 where clave = 'texto_evento_inminente'
   and valor like '%pero no te podemos asegurar que haya%';

update fragmentos
   set texto = replace(texto, 'se atiende por orden de llegada, y no se puede asegurar que haya un traje en tu talle',
                              'se atiende por orden de llegada, sin poder asegurar que haya un traje en tu talle'),
       version = version + 1,
       editado_por = 'claude-code 5/12: evento hoy o mañana sin la palabra «no»'
 where id = 'a9f10000-0000-4000-8000-000000000701'
   and texto like '%y no se puede asegurar que haya un traje en tu talle%';
