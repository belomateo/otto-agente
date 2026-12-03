// Derivar a una persona, en código. Lo usan derivar_a_persona (cuando decide el modelo) y las
// derivaciones duras que decide el código sin preguntarle al modelo (AGENTE.md § 2 y § 10).
//
// Evento muy cercano (decisión #8 de Mateo, 14/9; desde el 10/10 hasta 2 días): un alquiler con el
// evento hoy, mañana o pasado mañana lo resuelve una persona. Se cuenta con la fecha de Argentina
// (NEGOCIO_TZ, supuesto #23): esos días derivan siempre; desde el tercero sigue el camino normal. Se deriva con
// motivo evento_inminente y un texto fijo que nunca dice que no, guardado en contexto_agente
// (clave texto_evento_inminente) para que el dueño lo edite en Configuración › Lucía.
// Desde el 5/10 (Mateo) ese texto le pasa al cliente el teléfono del local, para que lo resuelva
// directo: es el único caso en que Lucía da otro contacto. El número vive en la base, no acá.

import type { Db } from "../db.ts";
import { DIAS_EVENTO_INMINENTE, type MotivoDerivacion } from "../enums.ts";
import { fechaLocal, sumarDias } from "../tiempo.ts";
import { describirHorarios, leerHorarioDelLocal } from "./horario_laboral.ts";
import type { ContextoHerramienta, Efectos } from "./tipos.ts";

export const CLAVE_TEXTO_EVENTO_INMINENTE = "texto_evento_inminente";
export const CLAVE_TEXTO_DERIVACION_DURA_GENERICA = "texto_derivacion_dura_generica";
export const CLAVE_TEXTO_DERIVACION_RECLAMO = "texto_derivacion_reclamo";
// 2/12 (Sofía): el de reclamo pasó a pedir disculpas y dar el teléfono del local; el descuento
// sigue con el texto de antes, en su propia clave (0126).
export const CLAVE_TEXTO_DERIVACION_DESCUENTO = "texto_derivacion_descuento";
export const CLAVE_TEXTO_DERIVACION_FALLO = "texto_derivacion_fallo";
// corporativo: la regla 12 pide juntar cinco datos (cuántas personas, rubro, prendas actuales,
// logo, proveedor) ANTES de que el equipo llame. Pero corporativo/uniforme son derivación dura
// por palabra clave, que corre ANTES del modelo y corta el turno: Lucía nunca llegaba a preguntar
// nada y el equipo recibía el contacto en blanco (red-team del 24/9, reproducido 2/2).
// La salida no es sacar el freno —perderíamos la garantía de que el contacto llegue— sino que el
// mensaje del traspaso haga ya la primera pregunta. De ahí en adelante la charla queda 'derivada'
// pero Lucía SIGUE contestando (corporativo no está en MOTIVOS_DE_SILENCIO_DERIVADA), así que
// junta los otros cuatro datos en los turnos siguientes y el equipo los lee en la charla.
export const CLAVE_TEXTO_DERIVACION_CORPORATIVO = "texto_derivacion_corporativo";
// devolucion_tardia (Mateo, 5/10): quiere devolver el traje después del día hábil siguiente al
// evento. Lucía le decía que no había problema; lo confirma el local, y este texto le pasa el
// teléfono (vive en la base, como el de evento hoy o mañana).
export const CLAVE_TEXTO_DEVOLUCION_TARDIA = "texto_devolucion_tardia";

// Respaldos en código (hallazgo de logica, 19/9, auditando la entrega de "ninguna derivación
// queda muda"): los 4 textos de arriba salen de contexto_agente, editables desde el panel sin
// redeploy — pero si el dueño deja una fila en blanco (por error, o mientras la edita), no puede
// volver el silencio que se acaba de cerrar. Un texto viejo, aunque quede desactualizado
// respecto de lo que se esté editando, es infinitamente mejor que nada. Solo para textos de
// DERIVACIÓN: texto_mensaje_no_soportado y el resto de contexto_agente no lo necesitan (ahí un
// texto vacío no deja a nadie mudo del todo — como mucho, sin ese aviso puntual).
// El de evento hoy o mañana no lleva el teléfono (vive en la base) ni "te paso con": esa frase la
// lee anuncia_sin_derivar como un pase sin ejecutar y descartaba el texto (ver turno.ts).
const RESPALDOS = {
  [CLAVE_TEXTO_EVENTO_INMINENTE]:
    "Como tu evento es en estos días y la agenda de turnos antes de esa fecha ya está completa, te recomiendo que te acerques cuanto antes al local, en España 764. El horario es: {horario} Te atienden por orden de llegada, aunque los turnos ya agendados tienen prioridad. El equipo va a hacer todo lo posible para conseguirte alguna alternativa, aunque sin poder asegurarte la disponibilidad: depende del talle de cada persona y solo se puede ver personalmente en el local.",
  [CLAVE_TEXTO_DERIVACION_DURA_GENERICA]: "Te paso con alguien del equipo para que te ayude con esto. En un rato te escriben.",
  [CLAVE_TEXTO_DERIVACION_RECLAMO]:
    "Disculpá las molestias, lo vamos a solucionar lo más pronto posible. Soy un agente de IA y solo doy turnos: por cualquier cuestión urgente, llamá al local al +54 9 341 253-5409.",
  [CLAVE_TEXTO_DERIVACION_DESCUENTO]: "Te leo. Esto lo sigue alguien del local: en un rato te escriben.",
  [CLAVE_TEXTO_DERIVACION_FALLO]: "Se me complicó de este lado. Ya avisé a alguien del local y en un rato te escriben.",
  [CLAVE_TEXTO_DERIVACION_CORPORATIVO]:
    "Los pedidos para empresas y uniformes los sigue un equipo aparte de Mr Otto, y ya les avisé. Para que te contacten con todo listo, ¿para cuántas personas sería?",
  [CLAVE_TEXTO_DEVOLUCION_TARDIA]:
    "La devolución es el día hábil siguiente al evento. Para devolverlo otro día, eso lo confirma el equipo del local: ya les avisé.",
} as const;

export type ClaveDerivacion = keyof typeof RESPALDOS;

// Como textoDeContexto, pero nunca null: si la fila está vacía o no existe, cae al respaldo de
// código. usoRespaldo queda para que quien llama pueda dejar rastro (datos.falta) de que hay una
// fila de contexto_agente para revisar, sin que eso le impida al cliente recibir algo.
export async function textoDeDerivacion(db: Db, clave: ClaveDerivacion): Promise<{ texto: string; usoRespaldo: boolean }> {
  const real = await textoDeContexto(db, clave);
  return real ? { texto: real, usoRespaldo: false } : { texto: RESPALDOS[clave], usoRespaldo: true };
}

// Lo mínimo que hace falta para derivar: una herramienta ya tiene todo esto en su
// ContextoHerramienta (lo satisface sin cast, por estructura); el turno (turno.ts), que deriva
// desde afuera de cualquier herramienta, arma este objeto más chico a mano.
export type ContextoDerivacion = { db: Db; conversacionId: string; derivacionTel?: string | null };

// Crea la fila en derivaciones (o reusa la pendiente de esta charla) y deja la conversación
// derivada: Lucía no contesta hasta que alguien la devuelva desde el panel.
// Pedido de Mateo (3/10): derivar la apaga (lucia_activa = false) hasta que alguien toque
// "Activar Lucía". El trigger de 0081 lo hace al pasar a 'derivada'; acá se repite para cuando
// el equipo ya la había reactivado en una charla derivada y Lucía vuelve a derivar.
export async function registrarDerivacion(
  ctx: ContextoDerivacion,
  motivo: MotivoDerivacion,
): Promise<{ id: string; yaEstaba: boolean }> {
  const previa = await ctx.db.consulta(
    `select id::text as id from derivaciones
      where conversacion_id = $1::uuid and estado = 'pendiente' order by creado_at limit 1`,
    [ctx.conversacionId],
  );
  let id = previa[0] ? String(previa[0].id) : null;
  if (!id) {
    const filas = await ctx.db.consulta(
      "insert into derivaciones (conversacion_id, motivo, destino_tel) values ($1::uuid, $2, $3) returning id::text as id",
      [ctx.conversacionId, motivo, ctx.derivacionTel ?? null],
    );
    id = String(filas[0].id);
  }
  await ctx.db.consulta(
    "update conversaciones set estado = 'derivada', lucia_activa = false where id = $1::uuid",
    [ctx.conversacionId],
  );
  return { id, yaEstaba: previa.length > 0 };
}

export function esEventoInminente(fechaEvento: string | null, ahora: Date, tz: string): boolean {
  if (!fechaEvento) return false;
  const hoy = fechaLocal(ahora, tz);
  return fechaEvento >= hoy && fechaEvento <= sumarDias(hoy, DIAS_EVENTO_INMINENTE);
}

export async function textoDeContexto(db: Db, clave: string): Promise<string | null> {
  const filas = await db.consulta("select valor from contexto_agente where clave = $1", [clave]);
  const valor = filas[0] ? String(filas[0].valor).trim() : "";
  return valor === "" ? null : valor;
}

// Evento esta semana sin turno antes (Sofía, 17/11; hasta entonces se derivaba al equipo): se le dice que se acerque
// cuanto antes al local, por orden de llegada, con el horario de la agenda en {horario}. No se deriva: la charla sigue
// con Lucía. Sale una vez por charla en la semana; después texto es null y el modelo contesta lo demás sin turnos.
export const DIAS_EVENTO_ESTA_SEMANA = 6;

export async function avisoEventoCercano(db: Db, conversacionId: string, ahora: Date): Promise<{ texto: string | null; usoRespaldo: boolean }> {
  const { texto: crudo, usoRespaldo } = await textoDeDerivacion(db, CLAVE_TEXTO_EVENTO_INMINENTE);
  const texto = crudo.includes("{horario}") ? crudo.replace("{horario}", describirHorarios(await leerHorarioDelLocal(db), []).local) : crudo;
  const ya = await db.consulta(
    `select 1 from mensajes where conversacion_id = $1::uuid and direccion = 'saliente'
        and enviado_at > $3::timestamptz - interval '7 days'
        and left(translate(contenido, '¿¡', ''), 40) = left(translate($2, '¿¡', ''), 40) limit 1`,
    [conversacionId, texto, ahora.toISOString()],
  );
  return { texto: ya.length ? null : texto, usoRespaldo };
}

// Lo mismo, listo para devolver desde una herramienta (buscar_horarios, agendar_turno).
export async function avisarPorEventoCercano(ctx: ContextoHerramienta): Promise<{ ok: true; datos: Record<string, unknown>; efectos?: Efectos }> {
  const { texto, usoRespaldo } = await avisoEventoCercano(ctx.db, ctx.conversacionId, ctx.ahora);
  const datos: Record<string, unknown> = { evento_esta_semana: true };
  if (usoRespaldo) datos.falta = `la fila de contexto_agente ${CLAVE_TEXTO_EVENTO_INMINENTE} está vacía: se usó el respaldo de código`;
  if (texto === null) {
    datos.nota = "Ya se le dijo que se acerque al local cuanto antes, sin turno y por orden de llegada. No ofrezcas turnos " +
      "ni repitas ese mensaje: contestá lo que pregunta.";
    return { ok: true, datos };
  }
  datos.nota = "No hay turno antes del evento: el sistema ya le manda el mensaje para que se acerque al local. No ofrezcas turnos ni escribas nada más.";
  return { ok: true, datos, efectos: { cortaTurno: true, mensajesAlCliente: [texto] } };
}
