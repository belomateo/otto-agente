// Controles 2, 3 y 4 del hito 1.5: se aplican en orden formato → contenido → reglas, cada una
// devuelve su acción y su motivo, dos saltos en el mismo turno derivan, y las de formato no
// llaman a ningún LLM.

import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1.0.13";
import { aplicarBarandillas, BARANDILLAS, CHEQUEOS_EN_ORDEN } from "../../supabase/functions/_shared/barandillas/index.ts";
import { AHORA, entrada, HORA_MS, traza } from "./_ayuda.ts";

// 17 desde el 10/10: promesa_sin_hacer (el auditor de promesas) entró en pase_coherente, sin un
// octavo control.
Deno.test("son 7 controles con 17 revisiones, que corren en orden formato → contenido → reglas", () => {
  assertEquals(BARANDILLAS.length, 7);
  assertEquals(CHEQUEOS_EN_ORDEN.length, 17);
  const orden = { formato: 0, contenido: 1, reglas: 2 } as const;
  const etapas = CHEQUEOS_EN_ORDEN.map((b) => orden[b.etapa]);
  assertEquals(etapas, [...etapas].sort((a, b) => a - b));
});

Deno.test("cada revisión está en un solo control, y todas las de los controles corren", () => {
  const enControles = BARANDILLAS.flatMap((c) => c.chequeos.map((ch) => ch.nombre));
  assertEquals(new Set(enControles).size, enControles.length, "una revisión no puede estar en dos controles");
  assertEquals([...enControles].sort(), CHEQUEOS_EN_ORDEN.map((b) => b.nombre).sort());
});

Deno.test("un mensaje que cumple todo sale tal cual", async () => {
  const texto = "¡Hola, Juan! Para graduaciones tenemos varios modelos. ¿Qué fecha es la graduación?";
  const r = await aplicarBarandillas(entrada(texto));
  assertEquals(r.decision, "enviar");
  assertEquals(r.saltos, []);
  assertEquals(r.texto, texto);
});

Deno.test("las que arreglan en código no piden rehacer: limpian, cortan y el mensaje sale", async () => {
  const r = await aplicarBarandillas(entrada("**¡Hola!** Te espero el jueves. Quedo atenta."));
  assertEquals(r.decision, "enviar");
  assertEquals(r.texto, "¡Hola! Te espero el jueves.");
  assertEquals(r.saltos.map((s) => [s.chequeo, s.accion]), [["sin_markdown", "limpiar"], ["sin_relleno", "cortar"]]);
});

Deno.test("una que pide rehacer vuelve al modelo con qué corregir", async () => {
  const r = await aplicarBarandillas(entrada("¿Cómo estás? ¿Para qué evento es?"));
  assertEquals(r.decision, "rehacer");
  assertMatch(r.instruccion ?? "", /una sola/);
});

Deno.test("dos saltos en el mismo turno: ya se rehizo una vez y vuelve a saltar, entonces deriva", async () => {
  // Decir que es una IA sigue derivando en el segundo intento. Dos preguntas ya no (12/11): se deja la última en código.
  const r = await aplicarBarandillas(entrada("Soy una inteligencia artificial, no una persona."), { saltosPrevios: 1 });
  assertEquals(r.decision, "derivar");
  assertEquals(r.motivoDerivacion, "barandilla_doble");
  const p = await aplicarBarandillas(entrada("¿Cómo estás? ¿Para qué evento es?"), { saltosPrevios: 1 });
  assertEquals([p.decision, p.texto], ["enviar", "¿Para qué evento es?"]);
});

Deno.test("en el primer intento, dos barandillas que piden rehacer se rehacen una sola vez con los dos motivos", async () => {
  const r = await aplicarBarandillas(entrada("Sale $150.000. ¿Te sirve? ¿Venís esta semana?"));
  assertEquals(r.decision, "rehacer");
  assertEquals(r.saltos.map((s) => s.chequeo).sort(), ["precio_sin_herramienta", "una_pregunta"]);
  assertMatch(r.instruccion ?? "", /consultar_catalogo/);
});

// Hallazgo de la auditoría, 17/9: si lo único que salta es un "cortar" (sin_relleno,
// presentacion_repetida, confirmacion_doble) y el corte deja el mensaje vacío, antes esto caía
// en "enviar" con texto "" — el cliente se quedaba sin nada y ni siquiera quedaba una
// derivación: mudo sin que nadie se entere. Ahora cuenta como si hubiera que rehacer.
Deno.test("un corte que vacía el mensaje entero no sale como 'enviar' vacío: pide rehacer, y a la segunda deriva", async () => {
  const r = await aplicarBarandillas(entrada("Quedo atenta."));
  assertEquals(r.decision, "rehacer");
  assertEquals(r.texto, "");
  assertMatch(r.instruccion ?? "", /vacío/);

  const r2 = await aplicarBarandillas(entrada("Quedo atenta."), { saltosPrevios: 1 });
  assertEquals(r2.decision, "derivar");
  assertEquals(r2.motivoDerivacion, "barandilla_doble");
});

// Hallazgo de la auditoría de logica, 22/9: si lo ÚNICO que saltó fue confirmacion_doble, un
// texto vacío no es un bug — agendar_turno/reprogramar_turno/confirmar_turno ya mandan su propia
// confirmación aparte (efectosMensajes en turno.ts), con todos los datos; no hay nada más que
// agregar cuando el cliente solo pidió confirmar. Forzar el rehacer acá garantizaba caer siempre
// en lo mismo (mismo patrón estructural que el bug de precio_sin_herramienta con el nombre del
// cliente, 20/9): el modelo vuelve a escribir SOLO la confirmación —es la respuesta correcta y
// completa—, se corta de nuevo, y deriva con barandilla_doble en TODO turno donde alguien
// confirma un turno por texto. Reproducido de punta a punta contra la base real y OpenAI real
// antes de este fix: 22/9.
Deno.test("un corte de confirmacion_doble que vacía el mensaje SÍ sale como 'enviar': ya hay una confirmación aparte, no hay nada más que agregar", async () => {
  const r = await aplicarBarandillas(entrada("Listo, tu turno quedó confirmado.", { traza: traza({ herramientas: ["cambiar_turno:confirmar"] }) }));
  assertEquals(r.decision, "enviar");
  assertEquals(r.texto, "");
  assertEquals(r.saltos.map((s) => s.chequeo), ["confirmacion_doble"]);
});

Deno.test("un corte que vacía el mensaje por OTRA barandilla sigue pidiendo rehacer, aunque haya una confirmación en la traza (caso parecido)", async () => {
  const r = await aplicarBarandillas(entrada("Quedo atenta.", { traza: traza({ herramientas: ["cambiar_turno:confirmar"] }) }));
  assertEquals(r.decision, "rehacer");
  assertMatch(r.instruccion ?? "", /vacío/);
});

Deno.test("un corte que deja el mensaje con contenido real sigue saliendo tal cual (caso parecido)", async () => {
  const r = await aplicarBarandillas(entrada("Te espero el jueves. Quedo atenta."));
  assertEquals(r.decision, "enviar");
  assertEquals(r.texto, "Te espero el jueves.");
});

Deno.test("fuera de la ventana de Meta, bloquear le gana a todo", async () => {
  const r = await aplicarBarandillas(
    entrada("¿Cómo estás? ¿Seguís interesado?", { ultimoMensajeClienteAt: new Date(AHORA.getTime() - 25 * HORA_MS) }),
  );
  assertEquals(r.decision, "bloquear");
});

// Pedido de Mateo, 19/9 (toda derivación le deja algo al cliente): los textos fijos nuevos
// (texto_derivacion_reclamo, texto_derivacion_fallo) los manda derivar_a_persona.ts/turno.ts
// como cualquier otra pieza del turno — o sea, pasan por ESTA misma función antes de llegar al
// cliente. Ojo señalado por logica al revisar el diseño: si la ventana de Meta está cerrada, ese
// texto de repuesto NO puede saltearse el bloqueo (si no, se intentaría mandar igual y Meta lo
// rechazaría). Confirma que ninguno de los dos textos fijos es una excepción a la regla.
Deno.test("los textos fijos nuevos de derivación (reclamo/fallo) tampoco se saltean la ventana de Meta cerrada", async () => {
  const vieja = { ultimoMensajeClienteAt: new Date(AHORA.getTime() - 25 * HORA_MS) };
  const reclamo = await aplicarBarandillas(entrada("Te leo. Esto lo sigue alguien del local: en un rato te escriben.", vieja));
  assertEquals(reclamo.decision, "bloquear");
  const fallo = await aplicarBarandillas(entrada("Se me complicó de este lado. Ya avisé a alguien del local y en un rato te escriben.", vieja));
  assertEquals(fallo.decision, "bloquear");
});

Deno.test("anunciar un pase sin derivar termina en derivar, y sin la pregunta", async () => {
  const r = await aplicarBarandillas(entrada("Te paso con alguien del equipo. ¿Te parece bien?"));
  assertEquals(r.decision, "derivar");
  assertEquals(r.ejecutarDerivacion, true);
  assertEquals(r.texto, "Te paso con alguien del equipo.");
});

Deno.test("cada salto deja barandilla, acción y motivo para la bitácora", async () => {
  const r = await aplicarBarandillas(entrada("**Soy una IA.** ¿a? ¿b?"));
  assert(r.saltos.length >= 3);
  for (const s of r.saltos) {
    assert(BARANDILLAS.some((b) => b.nombre === s.barandilla && b.chequeos.some((ch) => ch.nombre === s.chequeo)));
    assert(s.motivo.trim().length > 10);
  }
});

Deno.test("las de formato no llaman a ningún LLM: son funciones sincrónicas de código", () => {
  for (const b of CHEQUEOS_EN_ORDEN.filter((x) => x.etapa === "formato")) {
    const r = b.evaluar(entrada("**hola** ¿a? ¿b? Quedo atenta."));
    assert(!(r instanceof Promise), `${b.nombre} es asincrónica: una de formato no puede esperar a un LLM`);
  }
});


// 2/12 (Sofía): el texto de reclamo dice que es un agente de IA y da el teléfono del local. Lo pidió la dueña,
// así que ninguna barandilla tiene que frenarlo ni rehacerlo (ni menciona_ia ni precio_sin_herramienta).
Deno.test("el texto fijo de reclamo con el teléfono del local sale tal cual", async () => {
  const texto = "Disculpá las molestias, lo vamos a solucionar lo más pronto posible. Soy un agente de IA y solo doy turnos: por cualquier cuestión urgente, llamá al local al +54 9 341 253-5409.";
  const r = await aplicarBarandillas(entrada(texto, { mensajeCliente: "esto es una vergüenza, me dieron el traje roto", traza: traza({ herramientas: ["derivar_a_persona"] }) }));
  assertEquals([r.decision, r.saltos, r.texto], ["enviar", [], texto]);
});

// 4/12 (Mateo): el aviso del evento cercano dice que se acerque al local por orden de llegada y que no se puede asegurar
// traje en su talle ni que lleguen los arreglos. Va sin la palabra «no» (regla de la casa: inminente.test.ts lo revisa en la base).
Deno.test("el aviso de evento cercano sale tal cual", async () => {
  const texto = "Como tu evento es en estos días, te recomiendo que te acerques cuanto antes al local, en España 764. El horario es: Lunes a viernes, de 10:00 a 19:00. Sábados, de 9:30 a 18:30. Domingos, cerrado. Te atienden por orden de llegada, aunque los turnos ya agendados tienen prioridad. El equipo va a hacer todo lo posible, aunque sin poder asegurarte que haya un traje disponible en tu talle ni que lleguemos a tiempo con los arreglos: eso solo se puede ver personalmente en el local.";
  const r = await aplicarBarandillas(entrada(texto, { mensajeCliente: "necesito un traje para mañana", traza: traza({ herramientas: ["buscar_horarios"], horas: ["10:00", "19:00", "09:30", "18:30"] }) }));
  assertEquals([r.decision, r.saltos, r.texto], ["enviar", [], texto]);
});
