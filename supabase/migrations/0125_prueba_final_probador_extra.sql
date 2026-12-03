-- 0125_prueba_final_probador_extra.sql — 2/12 (audios de Sofía vía Mateo): la prueba final va sí o sí el día
-- antes del evento («si el evento es el 5, se mide el 4»); nunca se adelanta, porque el traje todavía no está
-- listo. Ese día toma turnos en todos los probadores del local y, si están llenos, en uno más, solo para la
-- prueba final. La regla de 0012 cortaba en cantidad_probadores para todos los tipos: ahora la prueba final
-- puede ir en el probador cantidad_probadores + 1. Ahora también se controla al cambiar el tipo, para que un
-- turno del probador extra no deje de ser prueba final. Idempotente.

create or replace function turnos_validar_probador()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_max int;
begin
  select cantidad_probadores into v_max from configuracion_agenda limit 1;
  if v_max is null then
    raise exception 'configuracion_agenda está vacía: aplicá supabase/seeds/horarios_duraciones.sql'
      using errcode = 'check_violation';
  end if;
  if new.probador > v_max + (case when new.tipo = 'prueba_final' then 1 else 0 end) then
    raise exception 'el probador % no existe: la agenda tiene % probador(es) (y uno más solo para la prueba final)', new.probador, v_max
      using errcode = 'check_violation', constraint = 'turnos_probador_check';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_validar_probador on turnos;
create trigger trg_validar_probador before insert or update of probador, tipo on turnos
  for each row execute function turnos_validar_probador();

revoke execute on function turnos_validar_probador() from public, anon, authenticated;

-- Mismo día (Mateo): la prueba final es de 11 a 18. prueba_final_hasta es el último arranque (0108) y dura 15 min.
update configuracion_agenda set prueba_final_desde = '11:00', prueba_final_hasta = '17:45';
