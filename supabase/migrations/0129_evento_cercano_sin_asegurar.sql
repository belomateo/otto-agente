-- 0129_evento_cercano_sin_asegurar.sql — 4/12 (Mateo): con el evento hoy o mañana se le dice que se acerque al local por
-- orden de llegada y se aclara que no se puede asegurar traje en su talle ni que lleguen a tiempo los arreglos. Sale
-- «la agenda ya está completa»: con el evento tan cerca no se buscan huecos, así que no siempre es cierto.
-- Cada update toca solo el texto viejo (si ya no está, no hace nada).

update contexto_agente
   set valor = 'Como tu evento es en estos días, te recomiendo que te acerques cuanto antes al local, en España 764. El horario es: {horario} Te atienden por orden de llegada, aunque los turnos ya agendados tienen prioridad. El equipo va a hacer todo lo posible, pero no te podemos asegurar que haya un traje disponible en tu talle ni que lleguemos a tiempo con los arreglos: eso solo se puede ver personalmente en el local.',
       version = version + 1,
       editado_por = 'claude-code 4/12: evento cercano sin asegurar talle ni arreglos (Mateo)'
 where clave = 'texto_evento_inminente'
   and valor like '%sin poder asegurarte la disponibilidad%';

update fragmentos
   set texto = replace(texto,
         'Si el evento es hoy o mañana, conviene acercarse cuanto antes al local: se atiende por orden de llegada.',
         'Si el evento es hoy o mañana, conviene acercarse cuanto antes al local: se atiende por orden de llegada, y no se puede asegurar que haya un traje en tu talle ni que lleguen a tiempo los arreglos.'),
       version = version + 1,
       editado_por = 'claude-code 4/12: evento hoy o mañana sin asegurar talle ni arreglos (Mateo)'
 where id = 'a9f10000-0000-4000-8000-000000000701'
   and texto like '%se atiende por orden de llegada.%';
