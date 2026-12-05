// El worker de verdad (hito 2.1, decisión #15 de Mateo, 15/9): toma trabajos de la cola y a los
// números habilitados les contesta Lucía con el turno completo de agente (_shared/turno), el mismo
// que corre el emulador. Lo que es de logica y vive acá: cuándo corre el turno (uno por charla a
// la vez y después de la quietud de la ráfaga), a quién le contesta Lucía, y entregar por
// WhatsApp lo que devuelve, burbuja por burbuja y dentro de la ventana de 24 hs.
//
// Todo pasa por la conexión directa a Postgres (Db, la misma interfaz que usa el turno): así las
// pruebas corren el worker entero adentro de una transacción con rollback.
import type { Db } from "../_shared/db.ts";
import type { Calendario } from "../_shared/herramientas/tipos.ts";
import { LIMITE_TURNO_MS, type ParametrosTurno, type ResultadoTurno, ULTIMO_INTENTO_MS } from "../_shared/turno/turno.ts";
import { botonDeTurno } from "../_shared/whatsapp/botones.ts";
import { type ConfigWhatsapp, enviarAudioPorId, enviarImagen, enviarImagenPorId, enviarTexto, subirMedia } from "../_shared/whatsapp/enviar.ts";
import { type Adjuntos, bajarAdjunto, nombreDeArchivo } from "./adjuntos.ts";
import {
  bajarMedioDeMeta,
  duracionOpusSegundos,
  guardarEnStorage,
  rutaDelAdjunto,
  TIPOS_QUE_BAJAMOS,
} from "../_shared/whatsapp/medios.ts";
import { promptDeLucia } from "./prompt.ts";
import { decidirRetomar } from "../_shared/llm/retomar.ts";
import { charlaParaRecontacto } from "../_shared/llm/recontacto.ts";
import { costoUsd } from "../_shared/llm/precios.ts";
import { prepararParaEnviar } from "../_shared/whatsapp/preparar.ts";
import { puedeTextoLibre } from "../_shared/whatsapp/ventana.ts";

// AGENTE.md § 3 paso 3: se espera a que el cliente deje de escribir 4 s, así una ráfaga se
// contesta junta. Con tope, para que un cliente que no para de escribir igual tenga respuesta.
export const QUIETUD_RAFAGA_MS = 4_000;
export const ESPERA_MAXIMA_RAFAGA_MS = 12_000;
// Una llamada atiende varios trabajos seguidos, pero solo toma uno nuevo si le alcanza el tiempo
// para terminarlo entero antes del límite de una Edge Function (~150 s, STACK.md § 8): si la
// cortan a la mitad, el trabajo queda trabado 5 minutos hasta que lo rescata el cron. Desde el 9/10
// un turno puede pensar hasta LIMITE_TURNO_MS + ULTIMO_INTENTO_MS (gpt-6.1-sol, pedido de Mateo),
// así que después de un turno largo no toma otro: lo levanta la llamada siguiente (el trigger al
// encolar, o el cron de cada minuto).
export const MAX_POR_LLAMADA = 10;
export const LIMITE_FUNCION_MS = 140_000;
// Si Meta falla, un reintento; si vuelve a fallar, lo que no salió queda en la bitácora.
export const PAUSA_REINTENTO_MS = 1_000;
// Los teléfonos ficticios de las pruebas (5490000000…, no existen): Lucía les contesta, estén o no
// en LUCIA_TELEFONOS, y la respuesta queda en la base, pero no sale nada por Meta.
export const PREFIJO_TELEFONO_FICTICIO = "5490000000";
// La marca con que mostrador_enviar (0028) guarda en la charla lo que escribe el equipo desde el
// panel: Lucía la lee en el historial; al cliente le llega sin ella.
export const MARCA_MOSTRADOR = "[mostrador] ";

export type Trabajo = { id: string; conversacion_id: string; payload: Record<string, unknown> | null };

// A quién le contesta Lucía (LUCIA_TELEFONOS): números en formato de Meta separados por coma, o
// "*" para todos. Vacío: a nadie.
export type ListaTelefonos = { todos: boolean; numeros: ReadonlySet<string> };

export function leerListaTelefonos(valor: string | null | undefined): ListaTelefonos {
  const partes = (valor ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  return { todos: partes.includes("*"), numeros: new Set(partes.filter((t) => t !== "*")) };
}

export const esTelefonoFicticio = (telefono: string) => telefono.startsWith(PREFIJO_TELEFONO_FICTICIO);

// Los ficticios no hace falta ponerlos en la lista: así los guiones de agente corren contra el
// worker sin tocar LUCIA_TELEFONOS.
export const contestaLucia = (lista: ListaTelefonos, telefono: string) =>
  lista.todos || lista.numeros.has(telefono) || esTelefonoFicticio(telefono);

// catalogo_alquiler.fotos guarda la ruta adentro del bucket público `catalogo` (la sube el
// panel); Meta necesita el link entero.
export function urlDeFoto(baseCatalogo: string, foto: string): string {
  if (/^https?:\/\//i.test(foto)) return foto;
  const base = baseCatalogo.endsWith("/") ? baseCatalogo : `${baseCatalogo}/`;
  return base + foto.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/");
}

export function esperaDeRafagaMs(ultimoMensajeAt: Date, ahora: Date): number {
  return Math.max(0, QUIETUD_RAFAGA_MS - (ahora.getTime() - ultimoMensajeAt.getTime()));
}

// Cuántos adjuntos se bajan antes de un turno, y cuánto tiempo se les da en total. Si bajar los
// archivos se comiera el tiempo del turno, el cliente esperaría de más, que es peor que quedarse
// sin el audio. Lo que no entra en el presupuesto queda 'pendiente' y lo levanta el turno siguiente.
export const MAX_ADJUNTOS_POR_TURNO = 4;
export const PRESUPUESTO_ADJUNTOS_MS = 10_000;

// Lo más que puede llevar UN trabajo de punta a punta: esperar que el cliente termine de escribir,
// bajar los adjuntos, pensar, el último intento, y guardar/extraer/mandar.
const MARGEN_FIN_DE_TRABAJO_MS = 10_000;
export const DURACION_MAXIMA_TRABAJO_MS =
  ESPERA_MAXIMA_RAFAGA_MS + PRESUPUESTO_ADJUNTOS_MS + LIMITE_TURNO_MS + ULTIMO_INTENTO_MS + MARGEN_FIN_DE_TRABAJO_MS;

// ¿Puede tomar otro trabajo esta llamada? El primero siempre; los demás, solo si entran enteros.
export const entraOtroTrabajo = (procesados: number, transcurridoMs: number) =>
  procesados < MAX_POR_LLAMADA && (procesados === 0 || transcurridoMs + DURACION_MAXIMA_TRABAJO_MS <= LIMITE_FUNCION_MS);

export type Dependencias = {
  wa: ConfigWhatsapp;
  telefonosLucia: ListaTelefonos;
  enviosEncendidos: boolean; // CRONS_ENVIOS=on (1.14): el "Confirmo" se le contesta a cualquiera
  tz: string;
  derivacionTel: string | null;
  baseFotos: string; // <SUPABASE_URL>/storage/v1/object/public/catalogo/
  adjuntos: Adjuntos; // el bucket privado, para las fotos que manda el equipo desde el panel
  calendario: Calendario;
  turno: (db: Db, p: ParametrosTurno) => Promise<ResultadoTurno>;
  fetcher: typeof fetch; // Meta
  ahora: () => Date;
  dormir: (ms: number) => Promise<void>;
};

const mensajeDeError = (e: unknown) => String((e as Error)?.message ?? e);

async function evento(db: Db, conversacionId: string, tipo: "ok" | "error", detalle: Record<string, unknown>) {
  try {
    await db.consulta("insert into eventos_agente (conversacion_id, tipo, detalle) values ($1::uuid, $2, $3::jsonb)", [
      conversacionId,
      tipo,
      JSON.stringify(detalle),
    ]);
  } catch (e) {
    console.error("worker: no se pudo escribir la bitácora", mensajeDeError(e));
  }
}

async function ultimoMensajeDelCliente(db: Db, conversacionId: string): Promise<Date | null> {
  const [f] = await db.consulta<{ at: Date | string | null }>(
    "select max(enviado_at) as at from mensajes where conversacion_id = $1::uuid and direccion = 'entrante'",
    [conversacionId],
  );
  return f?.at ? new Date(f.at) : null;
}

async function textoFijo(db: Db, clave: string): Promise<string | null> {
  const [f] = await db.consulta<{ valor: unknown }>("select valor from contexto_agente where clave = $1", [clave]);
  return typeof f?.valor === "string" && f.valor.trim() ? f.valor : null;
}

async function conReintento<T>(d: Dependencias, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch {
    await d.dormir(PAUSA_REINTENTO_MS);
    return await fn();
  }
}

// Texto libre del propio worker (la respuesta al "Confirmo"): sale y queda en la charla.
async function responder(db: Db, d: Dependencias, conversacionId: string, telefono: string, texto: string, etapa: string) {
  if (!puedeTextoLibre(await ultimoMensajeDelCliente(db, conversacionId), d.ahora())) {
    await evento(db, conversacionId, "error", { etapa, error: "fuera de la ventana de 24 hs: solo se puede mandar una plantilla" });
    return;
  }
  const simulado = esTelefonoFicticio(telefono);
  const partes = prepararParaEnviar([texto]);
  const wamids: (string | null)[] = [];
  for (const parte of partes) {
    const waMessageId = simulado ? null : await conReintento(d, () => enviarTexto(d.wa, telefono, parte, d.fetcher));
    await db.consulta(
      "insert into mensajes (conversacion_id, wa_message_id, direccion, tipo, contenido) values ($1::uuid, $2, 'saliente', 'texto', $3)",
      [conversacionId, waMessageId, parte],
    );
    wamids.push(waMessageId);
  }
  await evento(db, conversacionId, "ok", { etapa, respuesta: partes.join("\n\n"), wa_message_ids: wamids, ...(simulado ? { simulado: true } : {}) });
}

// Las burbujas que el turno guardó (paso 9, sin wamid) y el cliente nunca recibió: afuera de la
// charla, así el panel muestra lo que de verdad le llegó y el próximo turno vuelve a contestar lo
// que quedó sin respuesta.
async function borrarSinEnviar(db: Db, conversacionId: string, burbujas: string[]) {
  for (const texto of burbujas) {
    await db.consulta(
      `delete from mensajes where id = (
         select id from mensajes
          where conversacion_id = $1::uuid and direccion = 'saliente' and wa_message_id is null and contenido = $2
          order by enviado_at desc limit 1)`,
      [conversacionId, texto],
    );
  }
}

// Anota las fotos en la charla ANTES de mandarlas, igual que las burbujas (0044). Antes se
// insertaban recién DESPUÉS de salir por Meta, y como las burbujas van primero, una caída de
// Meta en la primera burbuja relanzaba el trabajo y las fotos no quedaban en ningún lado: el
// reintento mandaba el texto y las fotos se perdían para siempre, sin un solo rastro. El cliente
// leía «te paso dos modelos» y no le llegaba ninguno (hallazgo de la auditoría del 17/9).
async function anotarFotos(db: Db, conversacionId: string, links: string[]) {
  const filas: { id: string; contenido: string }[] = [];
  for (const link of links) {
    // Detrás de la última burbuja: el turno fecha las suyas con el reloj de la función y la base
    // tiene el suyo; así la charla queda en el orden en que salió.
    const [f] = await db.consulta<{ id: string }>(
      `insert into mensajes (conversacion_id, direccion, tipo, contenido, enviado_at)
       select $1::uuid, 'saliente', 'imagen', $2,
              greatest(clock_timestamp(), max(enviado_at) + interval '10 milliseconds')
         from mensajes where conversacion_id = $1::uuid
       returning id::text as id`,
      [conversacionId, link],
    );
    if (f) filas.push({ id: f.id, contenido: link });
  }
  return filas;
}

// Manda las fotos ya anotadas y les completa el wamid. Una foto que falla NO tumba el turno —el
// texto ya salió, que es lo que importa— pero queda en la bitácora y su fila sigue pendiente, así
// que el próximo reintento la vuelve a intentar en vez de darla por perdida.
async function mandarFotos(
  db: Db,
  d: Dependencias,
  conversacionId: string,
  telefono: string,
  filas: { id: string; contenido: string }[],
  simulado: boolean,
) {
  let enviadas = 0;
  for (const f of filas) {
    try {
      const waMessageId = simulado ? null : await conReintento(d, () => enviarImagen(d.wa, telefono, f.contenido, d.fetcher));
      if (waMessageId) await db.consulta("update mensajes set wa_message_id = $2 where id = $1::uuid", [f.id, waMessageId]);
      enviadas++;
      if (enviadas < filas.length) await d.dormir(300);
    } catch (e) {
      await evento(db, conversacionId, "error", { etapa: "envio-foto", foto: f.contenido, error: mensajeDeError(e) });
    }
  }
  return enviadas;
}

// Lo que devolvió el turno sale por Meta en orden: primero las burbujas, cada una completa su fila
// con el wamid; después las fotos. Si una burbuja no sale ni con el reintento se cortan las que
// siguen (el orden importa). El turno no se repite: ya corrió, ya agendó si tenía que agendar.
// Si el turno guardó sus burbujas tal como las escribió (el turno de antes de 2.3), se cambian en
// la charla por las preparadas: la charla guarda lo que de verdad le llega al cliente.
async function reemplazarBurbujas(db: Db, conversacionId: string, viejas: string[], nuevas: string[]) {
  await borrarSinEnviar(db, conversacionId, viejas);
  for (const texto of nuevas) {
    await db.consulta(
      `insert into mensajes (conversacion_id, direccion, tipo, contenido, enviado_at)
       select $1::uuid, 'saliente', 'texto', $2, greatest(clock_timestamp(), max(enviado_at) + interval '10 milliseconds')
         from mensajes where conversacion_id = $1::uuid`,
      [conversacionId, texto],
    );
  }
}

// La fila de una burbuja que todavía no salió. Se busca por contenido porque el turno las
// guardó él (paso 9) y el worker no tiene sus ids.
async function filaDeBurbuja(db: Db, conversacionId: string, texto: string) {
  const [f] = await db.consulta<{ id: string }>(
    `select id::text as id from mensajes
      where conversacion_id = $1::uuid and direccion = 'saliente' and wa_message_id is null
        and no_enviado_motivo is null and contenido = $2
      order by enviado_at limit 1`,
    [conversacionId, texto],
  );
  return f?.id ?? null;
}

// Manda las burbujas en orden, marcando cada fila ANTES de llamar a Meta (0044). Si Meta falla
// (ya con el reintento adentro), limpia la marca —sabemos que no salió, porque la excepción la
// manejamos nosotros— y RELANZA: el trabajo vuelve a la cola en vez de darse por hecho, que era
// el agujero por el que se perdían respuestas. La marca sin limpiar queda solo si el proceso
// muere en el medio: ese es el caso "en duda" que retomarEnvio no repite.
async function mandarBurbujas(db: Db, d: Dependencias, conversacionId: string, telefono: string, burbujas: string[]) {
  let enviadas = 0;
  for (const texto of burbujas) {
    const id = await filaDeBurbuja(db, conversacionId, texto);
    if (id) await db.consulta("update mensajes set enviando_at = now() where id = $1::uuid", [id]);
    try {
      const waMessageId = await conReintento(d, () => enviarTexto(d.wa, telefono, texto, d.fetcher));
      if (id) await db.consulta("update mensajes set wa_message_id = $2 where id = $1::uuid", [id, waMessageId]);
      enviadas++;
      if (enviadas < burbujas.length) await d.dormir(300);
    } catch (e) {
      if (id) await db.consulta("update mensajes set enviando_at = null where id = $1::uuid", [id]);
      await evento(db, conversacionId, "error", { etapa: "envio", error: mensajeDeError(e), sin_enviar: burbujas.slice(enviadas) });
      throw e;
    }
  }
  return enviadas;
}

// El trabajo ya pensó (cola_trabajos.respondido_at) y se está reintentando: NO se vuelve a correr
// el turno —Lucía nunca piensa dos veces lo mismo y el cliente recibiría otra respuesta— sino que
// se termina de mandar lo que quedó sin salir. Si alguna burbuja quedó "en duda" (marcada como
// enviándose y sin wamid: el proceso murió en el medio), no se reintenta: se marca y la charla va
// a una persona, que ve el hilo y decide. Mejor que falte un mensaje a que el cliente lo reciba
// dos veces.
async function retomarEnvio(db: Db, d: Dependencias, t: Trabajo, telefono: string) {
  // Solo lo que dejó Lucía: si en el medio alguien del local escribió desde el panel, ese mensaje
  // es del mostrador y lo manda enviarDelMostrador con su propio trabajo — acá saldría con la
  // marca «[mostrador] » puesta, que es interna y el cliente no tiene que ver (hallazgo de la
  // auditoría del 16/9).
  const pendientes = await db.consulta<{ id: string; contenido: string | null; tipo: string; enviando_at: Date | string | null }>(
    `select id::text as id, contenido, tipo, enviando_at from mensajes
      where conversacion_id = $1::uuid and direccion = 'saliente' and wa_message_id is null and no_enviado_motivo is null
        and contenido not like $2
      order by enviado_at`,
    [t.conversacion_id, `${MARCA_MOSTRADOR}%`],
  );
  const enDuda = pendientes.filter((m) => m.enviando_at);
  if (enDuda.length) {
    await db.consulta(
      `update mensajes set no_enviado_motivo = 'error_al_enviar'
        where conversacion_id = $1::uuid and direccion = 'saliente' and wa_message_id is null
          and no_enviado_motivo is null and contenido not like $2`,
      [t.conversacion_id, `${MARCA_MOSTRADOR}%`],
    );
    await db.consulta("select cola_derivar_por_fallo($1::uuid, $2)", [
      t.conversacion_id,
      "un mensaje quedó en duda (se estaba mandando cuando se cortó): no se reintenta",
    ]);
    return { retomado: true, en_duda: enDuda.length, derivada: true };
  }
  const textos = pendientes.filter((m) => m.tipo === "texto" && m.contenido).map((m) => m.contenido as string);
  const fotos = pendientes.filter((m) => m.tipo === "imagen" && m.contenido).map((m) => ({ id: m.id, contenido: m.contenido as string }));
  if (!textos.length && !fotos.length) return { retomado: true, nada_pendiente: true };
  if (!puedeTextoLibre(await ultimoMensajeDelCliente(db, t.conversacion_id), d.ahora())) {
    await borrarSinEnviar(db, t.conversacion_id, textos);
    for (const f of fotos) await db.consulta("delete from mensajes where id = $1::uuid", [f.id]);
    await evento(db, t.conversacion_id, "error", {
      etapa: "envio",
      error: "fuera de la ventana de 24 hs: solo se puede mandar una plantilla",
      sin_enviar: textos,
    });
    return { retomado: true, enviadas: 0 };
  }
  const simulado = esTelefonoFicticio(telefono);
  const enviadas = simulado ? 0 : await mandarBurbujas(db, d, t.conversacion_id, telefono, textos);
  const fotosEnviadas = await mandarFotos(db, d, t.conversacion_id, telefono, fotos, simulado);
  return { retomado: true, enviadas, ...(fotosEnviadas ? { fotos_enviadas: fotosEnviadas } : {}), ...(simulado ? { simulado: true } : {}) };
}

async function entregar(db: Db, d: Dependencias, conversacionId: string, telefono: string, r: ResultadoTurno) {
  // Lo que sale lo prepara el envío (2.2, decisión #17): sin «¡» ni «¿» y en 1, 2 o 3 mensajes
  // según el largo. Si el turno ya lo preparó, esto no cambia nada.
  const burbujas = prepararParaEnviar(r.mensajesAlCliente);
  const yaPreparadas = burbujas.length === r.mensajesAlCliente.length && burbujas.every((b, i) => b === r.mensajesAlCliente[i]);
  if (!yaPreparadas) await reemplazarBurbujas(db, conversacionId, r.mensajesAlCliente, burbujas);
  const resumen = {
    burbujas: burbujas.length,
    fotos: r.imagenes.length,
    derivo: r.derivo,
    motivo: r.motivoDerivacion ?? null,
    ...(r.bloqueadoPorVentana ? { bloqueado_por_ventana: true } : {}),
  };
  if (!burbujas.length && !r.imagenes.length) return resumen;

  if (!puedeTextoLibre(await ultimoMensajeDelCliente(db, conversacionId), d.ahora())) {
    await borrarSinEnviar(db, conversacionId, burbujas);
    await evento(db, conversacionId, "error", {
      etapa: "envio",
      error: "fuera de la ventana de 24 hs: solo se puede mandar una plantilla",
      sin_enviar: burbujas,
    });
    return { ...resumen, enviadas: 0 };
  }

  const simulado = esTelefonoFicticio(telefono);
  // Primero se anotan las fotos, después sale todo: si Meta se cae en el medio, quedan pendientes
  // en la charla y el reintento las manda.
  const filasDeFotos = await anotarFotos(db, conversacionId, r.imagenes.map((foto) => urlDeFoto(d.baseFotos, foto)));
  if (!simulado) await mandarBurbujas(db, d, conversacionId, telefono, burbujas);

  if (!simulado && burbujas.length > 0 && filasDeFotos.length > 0) await d.dormir(300);
  const fotosEnviadas = await mandarFotos(db, d, conversacionId, telefono, filasDeFotos, simulado);

  return { ...resumen, enviadas: burbujas.length, fotos_enviadas: fotosEnviadas, ...(simulado ? { simulado: true } : {}) };
}

// Mientras el último mensaje de la charla tenga menos de 4 s, espera: los que lleguen en ese rato
// entran en la misma ráfaga. creado_at del trabajo es cuándo entró el mensaje a la base.
async function esperarQuietud(db: Db, d: Dependencias, conversacionId: string) {
  const inicio = d.ahora().getTime();
  for (;;) {
    const [f] = await db.consulta<{ at: Date | string | null }>(
      "select max(creado_at) as at from cola_trabajos where conversacion_id = $1::uuid",
      [conversacionId],
    );
    if (!f?.at) return;
    const espera = esperaDeRafagaMs(new Date(f.at), d.ahora());
    const queda = ESPERA_MAXIMA_RAFAGA_MS - (d.ahora().getTime() - inicio);
    if (espera === 0 || queda <= 0) return;
    await d.dormir(Math.min(espera, queda));
  }
}

async function confirmarPorBoton(db: Db, d: Dependencias, t: Trabajo, turnoId: string, telefono: string) {
  const [f] = await db.consulta<{ r: string }>("select turno_confirmar_por_boton($1::uuid, $2::uuid) as r", [
    turnoId,
    t.conversacion_id,
  ]);
  const resultado = f?.r;
  await evento(db, t.conversacion_id, "ok", { etapa: "boton-confirmo", turno_id: turnoId, resultado });
  if (resultado === "no_corresponde") return;
  if (!d.enviosEncendidos && !contestaLucia(d.telefonosLucia, telefono)) return;
  const texto = await textoFijo(db, "texto_turno_confirmado");
  if (texto) await responder(db, d, t.conversacion_id, telefono, texto, "boton-confirmo");
}

// Un mensaje del equipo (Responder desde el panel, 0028): sale tal cual lo escribieron, sin la
// marca, aunque la charla ya no esté tomada. No pasa por Lucía ni por LUCIA_TELEFONOS: lo escribe
// una persona. Si Meta falla también en el reintento, el trabajo vuelve a la cola (hasta 3 veces,
// y queda en la bitácora); lo único que hace es mandar, y si ya salió no lo repite.
async function enviarDelMostrador(db: Db, d: Dependencias, t: Trabajo, telefono: string) {
  const mensajeId = String(t.payload?.mensaje_id ?? "");
  const [m] = await db.consulta<{ contenido: string | null; wa_message_id: string | null }>(
    "select contenido, wa_message_id from mensajes where id = $1::uuid and conversacion_id = $2::uuid and direccion = 'saliente'",
    [mensajeId, t.conversacion_id],
  );
  if (!m?.contenido) {
    await evento(db, t.conversacion_id, "error", { etapa: "mostrador", mensaje_id: mensajeId, error: "el mensaje no está en la charla" });
    return;
  }
  if (m.wa_message_id) return;
  if (!puedeTextoLibre(await ultimoMensajeDelCliente(db, t.conversacion_id), d.ahora())) {
    // Lo escribió una persona: no se borra como las burbujas de Lucía, se marca (0042). Si no,
    // queda en la charla igual que uno que sí salió y quien lo escribió cree que llegó.
    await db.consulta("update mensajes set no_enviado_motivo = 'ventana_cerrada' where id = $1::uuid", [mensajeId]);
    await evento(db, t.conversacion_id, "error", {
      etapa: "mostrador",
      mensaje_id: mensajeId,
      error: "fuera de la ventana de 24 hs: solo se puede mandar una plantilla",
      no_enviado_motivo: "ventana_cerrada",
    });
    return;
  }
  const texto = m.contenido.startsWith(MARCA_MOSTRADOR) ? m.contenido.slice(MARCA_MOSTRADOR.length) : m.contenido;
  const simulado = esTelefonoFicticio(telefono);
  const waMessageId = simulado ? null : await conReintento(d, () => enviarTexto(d.wa, telefono, texto, d.fetcher));
  if (waMessageId) await db.consulta("update mensajes set wa_message_id = $2 where id = $1::uuid", [mensajeId, waMessageId]);
  await evento(db, t.conversacion_id, "ok", {
    etapa: "mostrador",
    mensaje_id: mensajeId,
    autor: t.payload?.autor ?? null,
    wa_message_id: waMessageId,
    ...(simulado ? { simulado: true } : {}),
  });
}

// Una foto del equipo desde el panel (0048). La foto vive en el bucket `adjuntos`, que es
// privado: se baja con la clave de servicio, se sube a /media de WhatsApp y se manda por
// media_id, así no hay que publicar la foto de un cliente en ninguna URL. El epígrafe, si lo
// hay, sale detrás como un mensaje de texto aparte (una fila de `mensajes` por cada mensaje de
// WhatsApp, y Lucía lo lee en el historial).
// Si algo falla, el trabajo vuelve a la cola: lo que ya salió tiene wa_message_id y no se repite.
async function enviarFotoDelMostrador(db: Db, d: Dependencias, t: Trabajo, telefono: string) {
  const mensajeId = String(t.payload?.mensaje_id ?? "");
  const epigrafeId = t.payload?.epigrafe_mensaje_id ? String(t.payload.epigrafe_mensaje_id) : null;
  const ruta = String(t.payload?.storage_path ?? "");
  const mime = String(t.payload?.mime ?? "image/jpeg");

  const [foto] = await db.consulta<{ wa_message_id: string | null }>(
    "select wa_message_id from mensajes where id = $1::uuid and conversacion_id = $2::uuid and direccion = 'saliente'",
    [mensajeId, t.conversacion_id],
  );
  if (!foto) {
    await evento(db, t.conversacion_id, "error", { etapa: "mostrador-foto", mensaje_id: mensajeId, error: "la foto no está en la charla" });
    return;
  }
  const [epigrafe] = epigrafeId
    ? await db.consulta<{ contenido: string | null; wa_message_id: string | null }>(
      "select contenido, wa_message_id from mensajes where id = $1::uuid and conversacion_id = $2::uuid",
      [epigrafeId, t.conversacion_id],
    )
    : [];
  // Ya salió todo en un intento anterior.
  if (foto.wa_message_id && (!epigrafeId || epigrafe?.wa_message_id)) return;

  if (!puedeTextoLibre(await ultimoMensajeDelCliente(db, t.conversacion_id), d.ahora())) {
    // Lo mandó una persona: se marca, no se borra (0042), igual que el texto del mostrador.
    await db.consulta(
      "update mensajes set no_enviado_motivo = 'ventana_cerrada' where id = any($1::uuid[]) and wa_message_id is null",
      [[mensajeId, ...(epigrafeId ? [epigrafeId] : [])]],
    );
    await evento(db, t.conversacion_id, "error", {
      etapa: "mostrador-foto",
      mensaje_id: mensajeId,
      error: "fuera de la ventana de 24 hs: solo se puede mandar una plantilla",
      no_enviado_motivo: "ventana_cerrada",
    });
    return;
  }

  const simulado = esTelefonoFicticio(telefono);
  let waFoto = foto.wa_message_id;
  if (!waFoto && !simulado) {
    const archivo = await conReintento(d, () => bajarAdjunto(d.adjuntos, ruta, mime, d.fetcher));
    const mediaId = await conReintento(d, () => subirMedia(d.wa, archivo, nombreDeArchivo(ruta), d.fetcher));
    waFoto = await conReintento(d, () => enviarImagenPorId(d.wa, telefono, mediaId, d.fetcher));
    await db.consulta("update mensajes set wa_message_id = $2 where id = $1::uuid", [mensajeId, waFoto]);
  }

  let waEpigrafe = epigrafe?.wa_message_id ?? null;
  if (epigrafe?.contenido && !waEpigrafe && !simulado) {
    const texto = epigrafe.contenido.startsWith(MARCA_MOSTRADOR) ? epigrafe.contenido.slice(MARCA_MOSTRADOR.length) : epigrafe.contenido;
    waEpigrafe = await conReintento(d, () => enviarTexto(d.wa, telefono, texto, d.fetcher));
    await db.consulta("update mensajes set wa_message_id = $2 where id = $1::uuid", [epigrafeId, waEpigrafe]);
  }

  await evento(db, t.conversacion_id, "ok", {
    etapa: "mostrador-foto",
    mensaje_id: mensajeId,
    foto: ruta,
    autor: t.payload?.autor ?? null,
    wa_message_id: waFoto,
    ...(epigrafeId ? { epigrafe_wa_message_id: waEpigrafe } : {}),
    ...(simulado ? { simulado: true } : {}),
  });
}

// Un audio grabado por el equipo en el panel (0109, pedido de Sofía 22/10). Mismo camino y
// mismas reglas que la foto: del bucket privado a /media y por media_id; fuera de las 24 hs se
// marca ventana_cerrada; a un teléfono ficticio no sale; si ya tiene wa_message_id no se repite.
// El media id real de Meta pisa el 'mostrador' que dejó la base (0055 exige uno).
async function enviarAudioDelMostrador(db: Db, d: Dependencias, t: Trabajo, telefono: string) {
  const mensajeId = String(t.payload?.mensaje_id ?? "");
  const ruta = String(t.payload?.storage_path ?? "");
  const mime = String(t.payload?.mime ?? "audio/ogg");

  const [audio] = await db.consulta<{ wa_message_id: string | null }>(
    "select wa_message_id from mensajes where id = $1::uuid and conversacion_id = $2::uuid and direccion = 'saliente'",
    [mensajeId, t.conversacion_id],
  );
  if (!audio) {
    await evento(db, t.conversacion_id, "error", { etapa: "mostrador-audio", mensaje_id: mensajeId, error: "el audio no está en la charla" });
    return;
  }
  if (audio.wa_message_id) return;

  if (!puedeTextoLibre(await ultimoMensajeDelCliente(db, t.conversacion_id), d.ahora())) {
    await db.consulta("update mensajes set no_enviado_motivo = 'ventana_cerrada' where id = $1::uuid", [mensajeId]);
    await evento(db, t.conversacion_id, "error", {
      etapa: "mostrador-audio",
      mensaje_id: mensajeId,
      error: "fuera de la ventana de 24 hs: solo se puede mandar una plantilla",
      no_enviado_motivo: "ventana_cerrada",
    });
    return;
  }

  const simulado = esTelefonoFicticio(telefono);
  let waAudio: string | null = null;
  if (!simulado) {
    const archivo = await conReintento(d, () => bajarAdjunto(d.adjuntos, ruta, mime, d.fetcher));
    const mediaId = await conReintento(d, () => subirMedia(d.wa, archivo, nombreDeArchivo(ruta), d.fetcher));
    waAudio = await conReintento(d, () => enviarAudioPorId(d.wa, telefono, mediaId, d.fetcher));
    await db.consulta("update mensajes set wa_message_id = $2, adjunto_media_id = $3 where id = $1::uuid", [mensajeId, waAudio, mediaId]);
  }

  await evento(db, t.conversacion_id, "ok", {
    etapa: "mostrador-audio",
    mensaje_id: mensajeId,
    audio: ruta,
    autor: t.payload?.autor ?? null,
    wa_message_id: waAudio,
    ...(simulado ? { simulado: true } : {}),
  });
}

// Si el equipo le escribió hace menos que esto, la persona está atendiendo y Lucía no se mete.
const EQUIPO_ATENDIENDO_MS = 2 * 60 * 60 * 1000;

// Lucía apagada y el cliente pide un turno (Mateo, 26/10, ver retomar.ts): se vuelve a prender en
// esta charla. La charla sigue derivada, así que no vuelve a derivar. Ante cualquier duda, no retoma.
async function retomaPorPedidoDeTurno(db: Db, conversacionId: string): Promise<boolean> {
  const mensajes = await db.consulta<{ direccion: "entrante" | "saliente"; contenido: string | null; transcripcion: string | null; enviado_at: string }>(
    `select direccion, contenido, transcripcion, enviado_at::text from mensajes
      where conversacion_id = $1::uuid order by enviado_at desc limit 12`,
    [conversacionId],
  );
  const delEquipo = mensajes.find((m) => m.direccion === "saliente" && m.contenido?.startsWith("[mostrador]"));
  // 3/11 (Jesús: «suspendo la visita» 22 minutos después de que el mostrador le escribió, y nadie contestó):
  // con el equipo atendiendo, Lucía solo entra si el cliente cancela; lo demás lo sigue llevando la persona.
  const equipoAtendiendo = !!delEquipo && Date.now() - Date.parse(delEquipo.enviado_at) < EQUIPO_ATENDIENDO_MS;
  if (mensajes[0]?.direccion !== "entrante") return false;
  const charla = charlaParaRecontacto(mensajes.reverse());
  let d = null;
  try {
    d = await decidirRetomar(charla);
  } catch (e) {
    console.error("decidirRetomar", e);
  }
  if (d) {
    await db.consulta("insert into consumo_llm (conversacion_id, modelo, tokens_in, tokens_out, costo_usd) values ($1::uuid, $2, $3, $4, $5)", [
      conversacionId, d.modelo, d.uso.tokensIn, d.uso.tokensOut, costoUsd(d.modelo, d.uso.tokensIn, d.uso.tokensOut, d.uso.tokensCacheados),
    ]).catch((e) => console.error("consumo_llm (retomar)", e));
  }
  if (!d?.retomar || (equipoAtendiendo && !d.cancela)) return false;
  await db.consulta("update conversaciones set lucia_activa = true where id = $1::uuid", [conversacionId]);
  await evento(db, conversacionId, "ok", { etapa: "retomar", nota: "Lucía retomó la charla porque el cliente pidió un turno", que_dijo: d.motivo });
  return true;
}

// Archivo (Mateo, 27/10): una charla sin mensajes en 48 hs pasa a «Archivadas» en el panel. Si el
// cliente vuelve a escribir, la charla vuelve a Lucía aunque la tuviera una persona: la derivación
// vieja queda atendida como vencida y, si hace falta, Lucía deriva de nuevo. La ráfaga son los
// mensajes de los últimos 15 minutos; lo anterior a eso es la última interacción.
const ARCHIVO_MS = 48 * 60 * 60 * 1000;

// La última interacción es lo anterior a la ráfaga o, si ya le contestamos después, esa respuesta. 5/12 (Guillermina):
// sin mirar las respuestas, cada mensaje de los primeros 15 minutos contaba como «volvió», cerraba la derivación
// recién hecha y Lucía seguía hablando (le ofreció adelantar la prueba final).
export function volvioTrasElArchivo(f: { ahora: string | null; antes: string | null; respuesta: string | null }): boolean {
  const ultima = Math.max(f.antes ? Date.parse(f.antes) : 0, f.respuesta ? Date.parse(f.respuesta) : 0);
  return !!f.ahora && !!f.antes && Date.parse(f.ahora) - ultima >= ARCHIVO_MS;
}

async function volvioDespuesDelArchivo(db: Db, conversacionId: string): Promise<boolean> {
  const [f] = await db.consulta<{ antes: string | null; ahora: string | null; respuesta: string | null }>(
    `with u as (select max(enviado_at) as ahora from mensajes where conversacion_id = $1::uuid and direccion = 'entrante')
     select (select max(enviado_at)::text from mensajes where conversacion_id = $1::uuid and enviado_at < u.ahora - interval '15 minutes') as antes,
            (select max(enviado_at)::text from mensajes where conversacion_id = $1::uuid and direccion = 'saliente' and enviado_at < u.ahora) as respuesta,
            u.ahora::text as ahora
       from u`,
    [conversacionId],
  );
  if (!f || !volvioTrasElArchivo(f)) return false;
  await db.consulta("update conversaciones set estado = 'activa', lucia_activa = true where id = $1::uuid", [conversacionId]);
  await db.consulta(
    "update derivaciones set estado = 'atendida', atendida_at = now(), atendida_por = 'vencida: 48 hs sin mensajes' where conversacion_id = $1::uuid and estado = 'pendiente'",
    [conversacionId],
  );
  await evento(db, conversacionId, "ok", { etapa: "archivo", nota: "El cliente volvió después de 48 hs: la charla vuelve a Lucía" });
  return true;
}

async function estadoDeLaCharla(db: Db, conversacionId: string) {
  const [f] = await db.consulta<{ estado: string; cliente_id: string; telefono: string; lucia_activa: boolean }>(
    `select c.estado, c.cliente_id::text as cliente_id, cl.telefono, c.lucia_activa
       from conversaciones c join clientes cl on cl.id = c.cliente_id
      where c.id = $1::uuid`,
    [conversacionId],
  );
  return f ?? null;
}

// Baja a nuestro Storage los audios y fotos que mandó el cliente y todavía no se bajaron (0055,
// 0056). Corre ANTES del turno, después de esperar la quietud de la ráfaga: así los mensajes de
// una misma tanda ya entraron todos y se bajan juntos.
//
// Nada de lo que pase acá puede tumbar el turno. Un audio que no se pudo bajar es un audio que
// no se pudo bajar: se marca 'error' con el motivo, el equipo lo ve en el CRM y Lucía contesta
// igual. Quedarse sin respuesta por un archivo roto sería mucho peor que quedarse sin el archivo.
export async function bajarMediosPendientes(db: Db, d: Dependencias, conversacionId: string): Promise<{ listos: number; fallados: number; quedan: number }> {
  const pendientes = await db.consulta<{ id: string; tipo: string; adjunto_media_id: string; adjunto_mime: string | null }>(
    `select id::text as id, tipo, adjunto_media_id, adjunto_mime
       from mensajes
      where conversacion_id = $1::uuid and adjunto_estado = 'pendiente'
      order by enviado_at`,
    [conversacionId],
  );
  if (!pendientes.length) return { listos: 0, fallados: 0, quedan: 0 };

  const marcarError = (id: string, motivo: string) =>
    db.consulta("update mensajes set adjunto_estado = 'error', adjunto_detalle = $2 where id = $1::uuid", [id, motivo.slice(0, 500)]);

  const arranque = d.ahora().getTime();
  let listos = 0, fallados = 0, atendidos = 0;

  for (const m of pendientes) {
    // El tope es por turno, no por siempre: lo que sobra queda 'pendiente' y lo toma el próximo.
    if (atendidos >= MAX_ADJUNTOS_POR_TURNO || d.ahora().getTime() - arranque > PRESUPUESTO_ADJUNTOS_MS) break;
    atendidos++;

    // Video y documento todavía no se bajan (pesan y no los pidió nadie), pero se marcan igual
    // para que en el CRM se vea que el cliente mandó algo. Una burbuja vacía haría que el equipo
    // conteste como si no hubiera mandado nada.
    if (!TIPOS_QUE_BAJAMOS.has(m.tipo)) {
      await marcarError(m.id, `todavía no se bajan los adjuntos de tipo «${m.tipo}»`);
      fallados++;
      continue;
    }

    try {
      const medio = await bajarMedioDeMeta(d.wa, m.adjunto_media_id, d.fetcher);
      // El mime del webhook es más específico que el del endpoint de medios ('audio/ogg;
      // codecs=opus' contra 'audio/ogg'), así que se prefiere el que ya teníamos.
      const mime = m.adjunto_mime || medio.mime;
      const ruta = rutaDelAdjunto(conversacionId, m.id, mime);
      await guardarEnStorage(d.adjuntos, ruta, medio.bytes, mime, d.fetcher);
      await db.consulta(
        `update mensajes
            set adjunto_estado = 'listo', adjunto_path = $2, adjunto_mime = $3,
                adjunto_bytes = $4, adjunto_segundos = $5, adjunto_detalle = null
          where id = $1::uuid`,
        [m.id, ruta, mime, medio.bytes.byteLength, duracionOpusSegundos(medio.bytes)],
      );
      listos++;
    } catch (e) {
      // Recuperable: el media id sigue guardado y sirve ~30 días, así que alguien puede volver a
      // ponerlo en 'pendiente' desde el panel y el próximo turno lo reintenta.
      await marcarError(m.id, mensajeDeError(e));
      fallados++;
    }
  }

  const quedan = pendientes.length - atendidos;
  await evento(db, conversacionId, fallados > 0 ? "error" : "ok", {
    etapa: "adjuntos",
    listos,
    fallados,
    ...(quedan > 0 ? { quedan_para_el_proximo_turno: quedan } : {}),
  });
  return { listos, fallados, quedan };
}

export async function procesarTrabajo(db: Db, t: Trabajo, d: Dependencias): Promise<void> {
  const conv = await estadoDeLaCharla(db, t.conversacion_id);
  if (!conv) throw new Error(`conversación ${t.conversacion_id}: no existe`);

  if (t.payload?.tipo === "mostrador") return await enviarDelMostrador(db, d, t, conv.telefono);
  if (t.payload?.tipo === "mostrador_foto") return await enviarFotoDelMostrador(db, d, t, conv.telefono);
  if (t.payload?.tipo === "mostrador_audio") return await enviarAudioDelMostrador(db, d, t, conv.telefono);
  // Alguien del local apretó "reintentar" sobre un adjunto que no se pudo bajar (0058). Solo se
  // baja lo que quedó pendiente y se termina: Lucía NO piensa ni contesta. El cliente no dijo
  // nada nuevo, así que mandarle un mensaje porque alguien tocó un botón sería escribirle sin
  // que lo haya pedido. Va antes del chequeo de estado de la charla a propósito, igual que las
  // dos ramas de arriba: un adjunto se tiene que poder recuperar aunque la charla ya la tenga
  // una persona — de hecho es justo cuando más falta hace, porque la está leyendo alguien.
  if (t.payload?.tipo === "adjuntos") {
    const r = await bajarMediosPendientes(db, d, t.conversacion_id);
    await evento(db, t.conversacion_id, r.fallados > 0 ? "error" : "ok", { etapa: "adjuntos-reintento", ...r });
    return;
  }

  // El botón "Confirmo" lo resuelve el código, con la charla activa o derivada (1.14).
  const boton = botonDeTurno(t.payload?.mensaje);
  if (boton?.accion === "confirmar") return await confirmarPorBoton(db, d, t, boton.turnoId, conv.telefono);

  // Ya pensó y se está reintentando (0044): se retoma el envío, no se vuelve a correr el turno.
  // Va antes del chequeo de estado a propósito: una respuesta ya pensada se termina de mandar
  // aunque alguien haya tomado la charla en el medio (decisión de Mateo, 16/9: lo que está en
  // vuelo no se corta).
  const [yaPenso] = await db.consulta<{ respondido_at: Date | string | null }>(
    "select respondido_at from cola_trabajos where id = $1::uuid",
    [t.id],
  );
  if (yaPenso?.respondido_at) {
    const retomado = await retomarEnvio(db, d, t, conv.telefono);
    await evento(db, t.conversacion_id, "ok", { etapa: "worker-retoma", ...retomado });
    return;
  }

  // Cerrada: el equipo dio la charla por terminada y no se reabre sola. (Con un mensaje nuevo
  // registrar_mensaje_entrante abre una conversación nueva, así que acá casi no llega: queda por
  // las dudas.)
  // 14/11 (Mateo: «que se puedan escuchar los audios y ver las imágenes»): las fotos y audios se bajaban solo cuando
  // contestaba Lucía. En una charla derivada, apagada o cerrada —justo las que lee una persona— quedaban en
  // «pendiente» para siempre y el panel no los podía mostrar. Ahora se bajan igual antes de cortar.
  const bajarAunqueNoConteste = () => bajarMediosPendientes(db, d, t.conversacion_id);
  if (conv.estado !== "activa" && conv.estado !== "derivada") {
    await bajarAunqueNoConteste();
    await evento(db, t.conversacion_id, "ok", { etapa: "worker", nota: `conversación ${conv.estado}: Lucía no contesta` });
    return;
  }
  // Botón on/off de Lucía (Mateo, 30/9): el mostrador puede silenciarla para esta charla sin
  // derivarla. La charla sigue abierta y ellos pueden escribirle al cliente.
  if (conv.estado === "derivada" && !conv.lucia_activa && await volvioDespuesDelArchivo(db, t.conversacion_id)) {
    conv.lucia_activa = true;
  }
  if (!conv.lucia_activa && !(await retomaPorPedidoDeTurno(db, t.conversacion_id))) {
    await bajarAunqueNoConteste();
    await evento(db, t.conversacion_id, "ok", { etapa: "worker", nota: "Lucía desactivada para esta charla" });
    return;
  }
  // "Necesito reprogramar" (1.14) queda anotado, y además SIGUE DE LARGO: el turno corre y Lucía
  // lo lee. Decía lo contrario ("todavía no entra en la ráfaga") y era cierto por tres horas el
  // 15/9, hasta que c638651 sumó 'button' a TIPOS_QUE_SON_TEXTO (rafaga.ts): desde entonces el
  // label del botón le llega a Lucía como si el cliente lo hubiera tipeado, y reprogramar_turno
  // lo resuelve igual. Corregido el 24/9 con la auditoría de las plantillas.
  // Hoy ninguna plantilla lleva botones (plantillas.ts), así que esta rama está dormida: queda
  // por si alguna vuelve a tenerlos.
  if (boton?.accion === "reprogramar") {
    await evento(db, t.conversacion_id, "ok", { etapa: "boton-reprogramar", turno_id: boton.turnoId });
  }
  if (!contestaLucia(d.telefonosLucia, conv.telefono)) {
    await bajarAunqueNoConteste();
    await evento(db, t.conversacion_id, "ok", { etapa: "worker", nota: "número fuera de LUCIA_TELEFONOS: sin respuesta" });
    return;
  }

  await esperarQuietud(db, d, t.conversacion_id);
  // Mientras esperaba, alguien pudo tomar la charla desde el panel. Desde el pedido de Mateo
  // (3/10) derivar apaga a Lucía (lucia_activa = false, trigger de 0081 y registrarDerivacion):
  // con la charla derivada solo contesta si alguien la volvió a activar. Antes (21/9) seguía
  // contestando sola y mandaba un "te paso con el equipo" tras otro.
  const despues = await estadoDeLaCharla(db, t.conversacion_id);
  if (despues?.estado !== "activa" && despues?.estado !== "derivada") {
    await bajarAunqueNoConteste();
    await evento(db, t.conversacion_id, "ok", { etapa: "worker", nota: `conversación ${despues?.estado}: Lucía no contesta` });
    return;
  }
  if (!despues?.lucia_activa) {
    await bajarAunqueNoConteste();
    await evento(db, t.conversacion_id, "ok", { etapa: "worker", nota: "Lucía desactivada para esta charla" });
    return;
  }
  // La tiene una persona: el turno corre igual, pero sabiendo que ya hay alguien atendiendo, así
  // no vuelve a derivar por un motivo nuevo ni abre otra fila en derivaciones.
  const yaDerivada = despues.estado === "derivada";

  // Los audios y fotos de esta ráfaga, bajados a nuestro Storage antes de pensar la respuesta:
  // el turno los necesita para poder leerlos, y el CRM para poder mostrarlos. Si algo falla,
  // queda marcado y el turno sigue igual.
  await bajarMediosPendientes(db, d, t.conversacion_id);

  const ahora = d.ahora();
  // La versión activa del corrector (10/10) y, si no hay, el prompt.md que se publicó con la función;
  // la copia vieja de la base es solo el respaldo (ver prompt.ts).
  const prompt = await promptDeLucia(db, ahora);
  const resultado = await d.turno(db, {
    clienteId: conv.cliente_id,
    telefono: conv.telefono,
    conversacionId: t.conversacion_id,
    ahora,
    tz: d.tz,
    calendario: d.calendario,
    derivacionTel: d.derivacionTel,
    prompt: prompt.texto,
    // Sin estos dos, agruparRafaga no puede leer los adjuntos del bucket y TODO audio o foto
    // queda como "no legible", aunque ya esté bajado y en 'listo'. Son opcionales a propósito
    // —el emulador de agente corre sin ellos y ahí no leer adjuntos es lo correcto—, y esa
    // misma opcionalidad hace que olvidarlos acá no rompa ni el tipado ni ninguna prueba con
    // doble: se ve solo en producción, como un cliente al que le contestan que no le pueden
    // leer el audio que sí está guardado.
    acceso: d.adjuntos,
    fetcher: d.fetcher,
    yaDerivada,
  });
  // El turno ya guardó sus mensajes (paso 9). Se marca ANTES de mandarlos: si se corta en el
  // medio del envío, el reintento retoma mandando en vez de pensar de nuevo (0044).
  await db.consulta("update cola_trabajos set respondido_at = now() where id = $1::uuid", [t.id]);

  const entrega = await entregar(db, d, t.conversacion_id, conv.telefono, resultado);

  // Los trabajos de los mensajes que entraron en esta ráfaga ya tienen respuesta. Si esto falla,
  // esos trabajos corren y el turno no encuentra nada nuevo que contestar: no hay doble respuesta.
  let absorbidos = 0;
  try {
    // Con la lista de lo que el turno leyó (0117), solo esos; sin ella (un doble de prueba), por hora como antes.
    const [f] = resultado.mensajesLeidos
      ? await db.consulta<{ n: number }>("select cola_absorber($1::uuid, $2::timestamptz, $3::uuid[]) as n", [t.id, ahora.toISOString(), resultado.mensajesLeidos])
      : await db.consulta<{ n: number }>("select cola_absorber($1::uuid, $2::timestamptz) as n", [t.id, ahora.toISOString()]);
    absorbidos = Number(f?.n ?? 0);
  } catch (e) {
    console.error("worker: cola_absorber falló", mensajeDeError(e));
  }
  // prompt: de dónde salieron las instrucciones de este turno: «archivo», «base» o, desde el 10/10,
  // «corrector vN» (la versión activa del corrector de la Bitácora, 0104). prompt_archivo_cambio: esa
  // versión se armó sobre otro prompt.md que el publicado hoy (prompt.ts).
  await evento(db, t.conversacion_id, "ok", {
    etapa: "worker-lucia", ...entrega, absorbidos, prompt: prompt.etiqueta,
    ...(prompt.archivoCambio ? { prompt_archivo_cambio: true } : {}),
  });
}

export async function atenderCola(db: Db, d: Dependencias, worker: string): Promise<number> {
  const inicio = d.ahora().getTime();
  let procesados = 0;
  let colaVacia = false;
  while (entraOtroTrabajo(procesados, d.ahora().getTime() - inicio)) {
    // setof: la cola vacía (o solo con charlas que ya tienen un turno en curso) da cero filas.
    const [t] = await db.consulta<Trabajo>(
      "select id::text as id, conversacion_id::text as conversacion_id, payload from cola_tomar_uno($1)",
      [worker],
    );
    if (!t) {
      colaVacia = true;
      break;
    }
    try {
      await procesarTrabajo(db, t, d);
      await db.consulta("select cola_terminar($1::uuid, true)", [t.id]);
    } catch (err) {
      console.error("worker: falló el trabajo", t.id, err);
      await db.consulta("select cola_terminar($1::uuid, false, $2)", [t.id, mensajeDeError(err)]);
      await evento(db, t.conversacion_id, "error", { etapa: "worker", error: mensajeDeError(err) });
    }
    procesados++;
  }
  // Se fue por tiempo (o por MAX_POR_LLAMADA) y no porque se vació la cola: pide otro worker. Con
  // el modelo que piensa, después de un turno de más de 13 s ya no entra otro en esta llamada, y el
  // segundo mensaje que el cliente mandó mientras Lucía pensaba quedaba esperando al cron de cada
  // minuto (hallazgo del trabajo 1, 9/10: 97 veces en 10 días). despertar_worker (0096) solo llama
  // si de verdad queda algo pendiente.
  if (!colaVacia && procesados > 0) await pedirRelevo(db);
  return procesados;
}

async function pedirRelevo(db: Db): Promise<void> {
  try {
    // Primero se pregunta si existe: sin 0096 aplicada, llamarla tiraría un error que, adentro de
    // una transacción (las pruebas), la deja inservible. Sin ella lo levanta el cron de contención.
    const [f] = await db.consulta<{ hay: boolean }>("select to_regprocedure('despertar_worker()') is not null as hay");
    if (f?.hay) await db.consulta("select despertar_worker()");
  } catch (e) {
    console.error("worker: no se pudo pedir otro worker", mensajeDeError(e));
  }
}
