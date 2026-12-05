// Evento hoy, mañana o pasado (decisión #8), o esta semana sin turno antes del evento: desde el 17/11 (Sofía) ya no
// se deriva. Sale una vez el texto fijo de contexto_agente (que nunca dice que no) para que se acerque al local por
// orden de llegada, y la charla sigue con Lucía. Se prueba en las puertas por donde podría colarse un turno
// (buscar_horarios, agendar_turno, reprogramar_turno) y el caso parecido (3 días, con lugar) que sigue normal.

import { assert, assertEquals } from "jsr:@std/assert@1.0.13";
import { aplicarBarandillas } from "../../supabase/functions/_shared/barandillas/index.ts";
import { trazaNueva } from "../../supabase/functions/_shared/traza.ts";
import { dbDesde } from "../../supabase/functions/_shared/db.ts";
import { esEventoInminente } from "../../supabase/functions/_shared/herramientas/derivacion.ts";
import { describirHorarios, leerHorarioDelLocal } from "../../supabase/functions/_shared/herramientas/horario_laboral.ts";
import { ejecutarHerramienta } from "../../supabase/functions/_shared/herramientas/index.ts";
import type { Resultado } from "../../supabase/functions/_shared/herramientas/tipos.ts";
import {
  AHORA,
  agendar,
  buscar,
  conBase,
  contar,
  crearTurno,
  esOk,
  esRechazo,
  fila,
  hueco,
  iso,
  JUEVES,
  local,
  LUNES,
  MARTES,
  MIERCOLES,
  prueba,
  TEXTO_EVENTO_INMINENTE,
  TZ,
} from "./_arnes.ts";

// @deno-types="npm:@types/pg@8.11.10"
import type pg from "npm:pg@8.13.1";

Deno.test("hoy, mañana o pasado mañana se cuenta con la fecha de Argentina, no con la de UTC (supuesto #23)", () => {
  const casiMedianoche = new Date("2030-06-03T23:30:00-03:00"); // en UTC ya es martes
  assertEquals(esEventoInminente("2030-06-03", casiMedianoche, TZ), true); // hoy
  assertEquals(esEventoInminente("2030-06-04", casiMedianoche, TZ), true); // mañana
  assertEquals(esEventoInminente("2030-06-05", casiMedianoche, TZ), true); // pasado mañana (2 días, desde el 10/10)
  assertEquals(esEventoInminente("2030-06-06", casiMedianoche, TZ), false); // en 3 días (en UTC serían 2)
  assertEquals(esEventoInminente("2030-06-02", casiMedianoche, TZ), false); // ya pasó: eso es otro rechazo
  assertEquals(esEventoInminente(null, casiMedianoche, TZ), false);
});

async function quedoAvisado(sql: pg.Client, conversacionId: string, r: Resultado) {
  esOk(r);
  assertEquals(r.datos.evento_esta_semana, true);
  assertEquals(r.efectos?.cortaTurno, true);
  assertEquals(r.efectos?.mensajesAlCliente, [TEXTO_EVENTO_INMINENTE]);
  assertEquals(await contar(sql, "select count(*)::int as n from derivaciones where conversacion_id = $1", [conversacionId]), 0);
  assertEquals((await fila(sql, "select estado, lucia_activa from conversaciones where id = $1", [conversacionId])), { estado: "activa", lucia_activa: true });
}

prueba("el aviso de evento cercano sale una sola vez: la segunda, Lucía sigue sin ofrecer turnos", async ({ ctx, sql, conversacionId }) => {
  await quedoAvisado(sql, conversacionId, await buscar(ctx, LUNES, MARTES, "novio", LUNES));
  await sql.query("insert into mensajes (conversacion_id, direccion, tipo, contenido, enviado_at) values ($1, 'saliente', 'texto', $2, $3)", [conversacionId, TEXTO_EVENTO_INMINENTE, AHORA.toISOString()]);
  const r = await buscar(ctx, LUNES, MARTES, "novio", LUNES);
  esOk(r);
  assertEquals(r.efectos, undefined);
  assert(String(r.datos.nota).startsWith("Ya se le dijo"));
});

prueba("evento esta semana (en 5 días) sin lugar antes: el aviso del local; a 17 días sigue el pase de siempre", async ({ ctx, sql, conversacionId, agenda }) => {
  agenda.lista = [];
  await quedoAvisado(sql, conversacionId, await buscar(ctx, LUNES, MARTES, "invitado", "2030-06-08"));
  await sql.query("delete from mensajes where conversacion_id = $1", [conversacionId]);
  const lejos = await buscar(ctx, LUNES, MARTES, "invitado", "2030-06-20");
  esOk(lejos);
  assertEquals(lejos.efectos, undefined);
  assert(!("sin_lugar_antes_del_evento" in lejos.datos));
});

prueba("buscar_horarios con el evento mañana (en la ficha) deriva en código y no ofrece turnos", async ({ ctx, sql, clienteId, conversacionId, agenda }) => {
  await sql.query("update clientes set fecha_evento = $2 where id = $1", [clienteId, MARTES]);
  agenda.lista = [hueco(MARTES, "16:00", 45)];
  const r = await buscar(ctx, LUNES, MARTES, "invitado");
  await quedoAvisado(sql, conversacionId, r);
  assertEquals(agenda.pedidos.length, 0, "ni siquiera le pide huecos a la agenda");
  assertEquals(ctx.traza.huecosOfrecidos, []);
  esOk(r);
  assert(!("huecos" in r.datos));
});

// 3/12 (Walter): ya alquiló, la prueba final es mañana y su turno no figura acá. El aviso de «acercate por orden de
// llegada» es para alquilar: a él no le sirve. Lucía tiene que pasar la charla, como con cualquier turno que no figura.
prueba("prueba final con el evento mañana y sin turno acá: no manda el aviso de evento cercano", async ({ ctx, sql, conversacionId, agenda }) => {
  const r = await buscar(ctx, LUNES, LUNES, "prueba_final", MARTES);
  esRechazo(r, "prueba_final_sin_turno_aca");
  assertEquals(agenda.pedidos.length, 0);
  assertEquals(await contar(sql, "select count(*)::int as n from mensajes where conversacion_id = $1", [conversacionId]), 0);
});

prueba("buscar_horarios con el evento hoy (lo manda el modelo) deriva y deja la fecha en la ficha", async ({ ctx, sql, clienteId, conversacionId }) => {
  const r = await buscar(ctx, LUNES, MARTES, "novio", LUNES);
  await quedoAvisado(sql, conversacionId, r);
  assertEquals((await fila(sql, "select fecha_evento::text as f from clientes where id = $1", [clienteId])).f, LUNES);
});

prueba("buscar_horarios con el evento pasado mañana también deriva (2 días desde el 10/10)", async ({ ctx, sql, conversacionId, agenda }) => {
  agenda.lista = [hueco(MARTES, "16:00", 45)];
  const r = await buscar(ctx, LUNES, MARTES, "invitado", MIERCOLES);
  await quedoAvisado(sql, conversacionId, r);
  assertEquals(agenda.pedidos.length, 0, "ni siquiera le pide huecos a la agenda");
});

prueba("buscar_horarios con el evento en 3 días sigue el camino normal (caso parecido)", async ({ ctx, sql, conversacionId, agenda }) => {
  agenda.lista = [hueco(MARTES, "16:00", 45)];
  const r = await buscar(ctx, LUNES, MARTES, "invitado", JUEVES);
  esOk(r);
  assertEquals((r.datos.huecos as unknown[]).length, 1);
  assertEquals(agenda.pedidos[0].fechaEvento, JUEVES, "la agenda recibe la fecha para el orden de urgencia");
  assertEquals(await contar(sql, "select count(*)::int as n from derivaciones where conversacion_id = $1", [conversacionId]), 0);
});

prueba("si la agenda devuelve derivar: evento_inminente, buscar_horarios lo respeta", async ({ ctx, sql, conversacionId, agenda }) => {
  agenda.derivar = "evento_inminente";
  agenda.lista = [hueco(JUEVES, "16:00", 45)];
  const r = await buscar(ctx, JUEVES, JUEVES, "invitado", "2030-06-20");
  await quedoAvisado(sql, conversacionId, r);
  assertEquals(ctx.traza.huecosOfrecidos, []);
});

prueba("agendar_turno con el evento mañana deriva en vez de agendar, aunque el hueco esté en la traza", async ({ ctx, sql, clienteId, conversacionId }) => {
  await sql.query("update clientes set nombre = 'Juan' where id = $1", [clienteId]);
  ctx.traza.huecosOfrecidos.push({ ...hueco(MARTES, "10:00", 45), tipo: "invitado" });
  const r = await agendar(ctx, MARTES, "10:00", "invitado", { fecha_evento: MARTES });
  await quedoAvisado(sql, conversacionId, r);
  assertEquals(await contar(sql, "select count(*)::int as n from turnos where cliente_id = $1", [clienteId]), 0);
  assertEquals((await fila(sql, "select fecha_evento::text as f from clientes where id = $1", [clienteId])).f, MARTES);
});

// 29/10 (Emi): ya no deriva; con el evento cerca se mueve, pero solo a un día antes del evento.
prueba("reprogramar_turno con el evento hoy no lo pasa al mismo día del evento", async ({ ctx, sql, clienteId }) => {
  await sql.query("update clientes set fecha_evento = $2 where id = $1", [clienteId, LUNES]);
  const turno = await crearTurno(sql, { clienteId, inicio: local(LUNES, "16:00") });
  ctx.traza.huecosOfrecidos.push({ ...hueco(LUNES, "17:00", 45), tipo: "invitado" });
  const r = await ejecutarHerramienta("cambiar_turno", { accion: "mover", turno_id: turno, fecha_hora: iso(LUNES, "17:00"), motivo: null }, ctx);
  assertEquals(r.ok, false);
  const t = await fila(sql, "select inicio from turnos where id = $1", [turno]);
  assertEquals(new Date(t.inicio).getTime(), local(LUNES, "16:00").getTime());
});

// Mateo, 5/10: el texto real lleva el teléfono del local. Sale por buscar_horarios, así que pasa
// por las barandillas: el anterior ("Te paso con un asesor…") lo descartaba anuncia_sin_derivar y
// el teléfono no puede leerse como precio.
// El de devolución tardía (0085) sale por derivar_a_persona y también pasa por las barandillas.
Deno.test({
  name: "los textos reales con el teléfono del local pasan las barandillas tal cual (5/10)",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: () =>
    conBase(async (sql) => {
      for (const [clave, herramienta] of [["texto_evento_inminente", "buscar_horarios"], ["texto_devolucion_tardia", "derivar_a_persona"]]) {
        const f = await fila(sql, "select valor from contexto_agente where clave = $1", [clave]);
        assert(f && String(f.valor).trim().length > 0, `falta ${clave} en contexto_agente`);
        assert(!/(^|[^\p{L}])no([^\p{L}]|$)/iu.test(String(f.valor)), `${clave} dice que no: ${f.valor}`);
        // 17/11: el de evento cercano lleva {horario}, que se completa con el horario de la agenda antes de enviarse.
        const horario = describirHorarios(await leerHorarioDelLocal(dbDesde(sql)), []);
        const texto = String(f.valor).replace("{horario}", horario.local);
        const traza = trazaNueva();
        traza.horasDevueltas.push(...horario.horas); // en producción el turno las siembra con el horario del contexto
        traza.llamadas.push({ herramienta, argumentos: {}, ok: true });
        const b = await aplicarBarandillas({
          texto, traza, ahora: AHORA, ultimoMensajeClienteAt: AHORA, esPrimerMensaje: false, nombreCliente: null,
        });
        assertEquals(b.decision, "enviar", `${clave}: ${JSON.stringify(b.saltos)}`);
        assertEquals(b.texto, texto, clave);
      }
    }),
});

Deno.test({
  name: "el texto fijo de evento hoy o mañana está cargado en la base real y no dice que no",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: () =>
    conBase(async (sql) => {
      const f = await fila(sql, "select valor from contexto_agente where clave = 'texto_evento_inminente'");
      assert(f && String(f.valor).trim().length > 0, "falta texto_evento_inminente en contexto_agente");
      assert(!/(^|[^\p{L}])no([^\p{L}]|$)/iu.test(String(f.valor)), `el texto dice que no: ${f.valor}`);
    }),
});

// 29/10 (Emi): ya tiene turno, el evento es pasado mañana y avisa que no puede venir. buscar_horarios
// ofrece dónde moverlo, solo hasta el día antes del evento, en vez de derivar.
prueba("buscar_horarios con el evento cerca y un turno ya dado ofrece horarios hasta el día antes", async ({ ctx, sql, clienteId, agenda }) => {
  await sql.query("update clientes set fecha_evento = $2 where id = $1", [clienteId, MIERCOLES]);
  await crearTurno(sql, { clienteId, inicio: local(LUNES, "16:00") });
  agenda.lista = [hueco(MARTES, "16:00", 45)];
  const r = await buscar(ctx, LUNES, MIERCOLES, "invitado");
  esOk(r);
  assertEquals(r.datos.derivar, undefined);
  assertEquals((r.datos.huecos as { dia: string }[]).length, 1);
  assertEquals(agenda.pedidos.at(-1)?.hasta, MARTES);
});
