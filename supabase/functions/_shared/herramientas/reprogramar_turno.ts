// reprogramar_turno(turno_id, fecha_hora) — mueve un turno del cliente (AGENTE.md § 4).
// Toca el mundo. Precondiciones en código: el turno existe, es de este cliente y sigue activo;
// si el evento es hoy o mañana no se mueve nada: se deriva en código (decisión #8); el hueco
// nuevo es futuro, no es antes que el turno (no se adelanta, 5/12), salió de buscar_horarios en este turno para el tipo del turno, entra en una
// franja de turnos en un probador que toma turnos ahí, dura lo que corresponde y no cae
// después del evento. Actualiza la misma fila (nunca crea otra encima), vuelve a "sin
// confirmar", mueve el evento de Calendar y manda la confirmación nueva armada en código.

import { esEstadoActivo, type TipoTurno } from "../enums.ts";
import { fechaLarga, fechaLocal, horaLocal } from "../tiempo.ts";
import { armarConfirmacion } from "./confirmacion.ts";
import { avisarPorEventoCercano, esEventoInminente } from "./derivacion.ts";
import { eligioElHorario } from "./eleccion.ts";
import { leerFicha } from "./ficha.ts";
import { dentroDeFranja, leerFranjas } from "./horario_laboral.ts";
import { type Herramienta, objeto, rechazo } from "./tipos.ts";
import { alCalendario, duracionDelTipo, huecosDeLaTraza, leerTurno, minutosEntre, moverAProbadorLibre } from "./turnos.ts";

type Args = { turno_id: string; fecha_hora: string; tipo?: TipoTurno | null };

export const reprogramarTurno: Herramienta<Args> = {
  nombre: "reprogramar_turno",
  tipo: "accion",
  descripcion: "Mueve a otro horario un turno que ya tiene el cliente. Antes, en este mismo turno, llamá a " +
    "buscar_horarios con el tipo de ese turno y usá una fecha_hora tal cual la devolvió. Nunca agendes uno " +
    "nuevo encima del que ya tiene. La confirmación nueva la manda el sistema en un mensaje aparte: no la repitas.",
  parametros: objeto({
    turno_id: { type: "string", format: "uuid", description: "El turno_id que figura en sus turnos." },
    fecha_hora: {
      type: "string",
      format: "date-time",
      description: "Una fecha_hora de las que devolvió buscar_horarios en este turno, sin cambiarla.",
    },
  }),
  async ejecutar(args, ctx) {
    const t = await leerTurno(ctx.db, args.turno_id.toLowerCase());
    if (!t) return rechazo("turno_inexistente", "Ese turno_id no existe. Usá el que figura en sus turnos del contexto.");
    if (t.clienteId !== ctx.cliente.id) {
      return rechazo("turno_de_otro_cliente", "Ese turno no es de este cliente: solo se mueven los turnos de la persona con la que hablás.");
    }
    if (!esEstadoActivo(t.estado) || !(t.fin > ctx.ahora)) {
      return rechazo(
        "turno_no_activo",
        `Ese turno ya no está activo (estado ${t.estado}) y no se mueve. Si quiere venir, buscá horarios y agendá uno nuevo.`,
      );
    }
    // 4/12 (Sofía, audio): Lucía movió la prueba final de Benjamín una hora antes y el traje no estaba listo (no
    // había vuelto de tintorería ni de sastrería). La prueba final no la mueve Lucía: la ve el equipo.
    if (t.tipo === "prueba_final") {
      return rechazo(
        "prueba_final_no_se_mueve",
        "La prueba final no se cambia de día ni de horario: el traje queda listo para ese turno. No le ofrezcas otros " +
          "horarios: decile que el cambio lo tiene que consultar con el equipo y pasá la charla con derivar_a_persona (dato_no_encontrado).",
      );
    }
    const ficha = await leerFicha(ctx.db, ctx.cliente.id);
    // 29/10 (Emi): con el evento cerca el turno se puede mover igual, pero a un día antes del evento.
    const inminente = esEventoInminente(ficha.fecha_evento, ctx.ahora, ctx.tz);

    const inicio = new Date(args.fecha_hora);
    // 5/12 (Mateo): Lucía no adelanta turnos (cancelar y pasarlo a más tarde, sí): si lo quiere antes, lo ve el equipo.
    if (inicio < t.inicio) {
      return rechazo(
        "turno_no_se_adelanta",
        "Un turno no se adelanta. No le ofrezcas horarios anteriores: decile que adelantarlo lo tiene que consultar con el " +
          "equipo y pasá la charla con derivar_a_persona (dato_no_encontrado). A un día u horario posterior sí se puede pasar.",
      );
    }
    if (inminente && fechaLocal(inicio, ctx.tz) >= ficha.fecha_evento!) {
      return rechazo("turno_despues_del_evento", "Con el evento tan cerca el turno tiene que quedar antes del día del evento. Ofrecé uno de buscar_horarios.");
    }
    if (!(inicio > ctx.ahora)) {
      return rechazo("hueco_en_el_pasado", "Esa fecha y hora ya pasó. Llamá a buscar_horarios y ofrecé un hueco que venga.");
    }
    // 8/10: el horario nuevo lo elige el cliente (eleccion.ts); «a la misma hora» cuenta.
    const eleccion = await eligioElHorario(ctx, inicio, t.inicio);
    if (!eleccion.ok) return rechazo("horario_no_elegido", eleccion.motivo);
    // 27/10: si se suma alguien a probarse, el turno pasa a doble (o triple) al moverlo.
    const tipo = args.tipo ?? t.tipo;
    const candidatos = huecosDeLaTraza(ctx.traza, tipo, inicio);
    if (candidatos.length === 0) {
      return rechazo(
        "hueco_no_ofrecido",
        `Esa fecha_hora no salió de buscar_horarios en este turno para el tipo ${tipo}. ` +
          "Llamá a buscar_horarios ahora, con ese tipo, y usá una de las que devuelva, tal cual.",
      );
    }
    const fin = new Date(candidatos[0].fin);
    const enFranja = dentroDeFranja(inicio, fin, (await leerFranjas(ctx.db)).franjas, ctx.tz);
    if (!enFranja.ok) {
      return rechazo("fuera_de_horario", `Ese horario queda fuera de los horarios de turnos: ${enFranja.motivo}. Ofrecé otro de buscar_horarios.`);
    }
    // La prueba final toma turnos en todos los probadores y en uno extra (0125): su hueco ya viene de la agenda.
    const probadores = candidatos.map((c) => c.probador).filter((p) => tipo === "prueba_final" || p <= enFranja.franja.probadores);
    if (probadores.length === 0) {
      return rechazo(
        "fuera_de_horario",
        `A esa hora toman turnos ${enFranja.franja.probadores} probadores y ninguno de los ofrecidos es de ellos. Ofrecé otro de buscar_horarios.`,
      );
    }
    const duracion = await duracionDelTipo(ctx.db, tipo);
    if (duracion !== null && duracion !== minutosEntre(inicio, fin)) {
      return rechazo("duracion_inconsistente", "La duración del hueco no coincide con la del tipo de turno. Volvé a llamar a buscar_horarios.");
    }
    if (ficha.fecha_evento && fechaLocal(inicio, ctx.tz) > ficha.fecha_evento) {
      return rechazo("turno_despues_del_evento", "Ese horario cae después del evento. Buscá un hueco antes de la fecha del evento.");
    }

    const movido = await moverAProbadorLibre(ctx.db, { turnoId: t.id, inicio, fin, probadores, tipo: args.tipo ?? null });
    if (!movido) {
      return rechazo("hueco_ocupado", "Ese horario se acaba de ocupar. Llamá otra vez a buscar_horarios y ofrecé otro.");
    }
    await alCalendario(ctx, "mover", {
      turnoId: t.id,
      inicio,
      fin,
      tipo,
      probador: movido.probador,
      nombre: ficha.nombre ?? "",
      telefono: ctx.cliente.telefono,
      googleEventId: t.googleEventId,
    });
    const confirmacion = await armarConfirmacion(ctx.db, { nombre: ficha.nombre, telefono: ctx.cliente.telefono, email: ficha.email, inicio, tz: ctx.tz });
    ctx.traza.resumenTurnoEmitido = true;
    ctx.traza.horasDevueltas.push(horaLocal(inicio, ctx.tz));

    const datos: Record<string, unknown> = {
      turno_id: t.id,
      dia: fechaLarga(inicio, ctx.tz),
      hora: horaLocal(inicio, ctx.tz),
      nota: "Turno movido. La confirmación nueva sale sola en un mensaje aparte: no la repitas.",
    };
    if (confirmacion.faltan.length) datos.faltan_en_la_confirmacion = confirmacion.faltan;
    return { ok: true, datos, efectos: { mensajesAlCliente: [confirmacion.texto], resumenTurnoId: t.id } };
  },
};
