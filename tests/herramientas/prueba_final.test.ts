// La prueba final (pedido de Sofía, 22/10): el último día abierto antes del evento, arrancando entre las 11:00
// y las 17:30. calcularHuecos es pura: no necesita base.

import { assertEquals } from "jsr:@std/assert@1.0.13";
import { calcularHuecos, type ReglasAgenda } from "../../supabase/functions/_shared/agenda/huecos.ts";

const TZ = "America/Argentina/Cordoba";
const h = (hh: number, mm = 0) => hh * 60 + mm;
// Lunes a viernes 10 a 19, sábado 9:30 a 18:30, domingo cerrado.
const franjas = [1, 2, 3, 4, 5].map((d) => ({ diaSemana: d, desde: h(10), hasta: h(19), probadores: 1 }))
  .concat([{ diaSemana: 6, desde: h(9, 30), hasta: h(18, 30), probadores: 1 }]);
const reglas = (pruebaFinal: boolean): ReglasAgenda => ({ // la ventana de producción (0108): 11:00 a 17:30
  franjas, escalonadoMin: 30, diasReservaUrgencia: null, duracionMin: 30, diasConfeccion: 1, diasSimultaneos: [], pruebaFinal: pruebaFinal ? { desde: h(11), hasta: h(17, 30), dias: [1, 2, 3, 4, 5] } : null, // dias: 0121
});
const huecos = (pruebaFinal: boolean, fechaEvento: string, cerrados: string[] = []) =>
  calcularHuecos(reglas(pruebaFinal), [], {
    desde: "2026-11-01", hasta: "2026-11-30", ahora: new Date("2026-10-22T12:00:00-03:00"), fechaEvento, tz: TZ,
    cerrados: new Set(cerrados), bloqueos: [],
  }).huecos.map((x) => new Date(x.inicio).toLocaleString("sv-SE", { timeZone: TZ }).slice(0, 16));

Deno.test("prueba final: el día antes del evento, de 11:00 a 17:30", () => {
  const r = huecos(true, "2026-11-27"); // viernes → jueves 26
  assertEquals(r[0], "2026-11-26 11:00");
  assertEquals(r[r.length - 1], "2026-11-26 17:30");
  assertEquals(r.every((x) => x.startsWith("2026-11-26")), true);
});

Deno.test("prueba final: nunca sábado (Sofía, 16/11): evento lunes o domingo → el viernes; un feriado también se saltea", () => {
  const r = huecos(true, "2026-11-30"); // lunes 30 → viernes 27 (sábado 28 no, domingo cerrado)
  assertEquals(r.length > 0 && r.every((x) => x.startsWith("2026-11-27")), true);
  assertEquals(huecos(true, "2026-11-29").every((x) => x.startsWith("2026-11-27")), true); // domingo 29 → viernes 27
  assertEquals(huecos(true, "2026-11-27", ["2026-11-26"]).every((x) => x.startsWith("2026-11-25")), true);
});

Deno.test("sin la regla (el panel) se ofrece cualquier hora y cualquier día", () => {
  const r = huecos(false, "2026-11-27");
  assertEquals(r[0], "2026-11-02 10:00");
});

// 26/11 (Sofía): el viernes 4/12 el probador 1 estaba lleno de pruebas finales cada 15 minutos y los otros probadores no
// tomaban ninguna, por el escalonado. La prueba final no se escalona: a esa hora va al siguiente probador libre.
Deno.test("prueba final: con el probador 1 ocupado a esa hora, se ofrece el probador 2 a la misma hora", () => {
  const dos = franjas.map((f) => ({ ...f, probadores: 2 }));
  const r = (sinEscalonado: boolean) =>
    calcularHuecos({ ...reglas(false), franjas: dos, duracionMin: 15, escalonadoMin: 15, sinEscalonado }, [
      { probador: 1, inicio: new Date("2026-11-27T11:00:00-03:00"), fin: new Date("2026-11-27T11:15:00-03:00") },
    ], {
      desde: "2026-11-27", hasta: "2026-11-27", ahora: new Date("2026-10-22T12:00:00-03:00"), fechaEvento: null, tz: TZ,
      cerrados: new Set(), bloqueos: [],
    }).huecos.filter((h) => h.inicio === new Date("2026-11-27T11:00:00-03:00").toISOString());
  assertEquals(r(true).map((h) => h.probador), [2]);
  assertEquals(r(false), []); // los demás tipos siguen escalonados
});

// 2/12 (audios de Sofía): «si el evento es el 5, se mide el 4, en el hueco que sea o en otro probador; no podemos
// adelantar turnos». Con los 3 probadores llenos ese día, va al probador extra; con todos llenos, no hay otro día.
Deno.test("prueba final: con los probadores llenos va al extra del mismo día, nunca antes", async () => {
  const { conProbadorExtra } = await import("../../supabase/functions/_shared/agenda/huecos.ts");
  const r = { ...reglas(true), franjas: conProbadorExtra(franjas, 3), duracionMin: 15, sinEscalonado: true };
  const lleno = (probadores: number[]) => probadores.map((probador) => ({
    probador, inicio: new Date("2026-12-04T10:00:00-03:00"), fin: new Date("2026-12-04T19:00:00-03:00"),
  }));
  const pedir = (ocupados: ReturnType<typeof lleno>) => calcularHuecos(r, ocupados, {
    desde: "2026-11-25", hasta: "2026-12-04", ahora: new Date("2026-11-24T12:00:00-03:00"), fechaEvento: "2026-12-05", tz: TZ,
    cerrados: new Set(), bloqueos: [],
  }).huecos;
  const conLugar = pedir(lleno([1, 2, 3]));
  assertEquals(conLugar.length > 0, true);
  assertEquals(conLugar.every((x) => x.probador === 4 && x.inicio.startsWith("2026-12-04")), true);
  assertEquals(pedir(lleno([1, 2, 3, 4])), []); // todo lleno: no se ofrece el 3 ni antes
});
