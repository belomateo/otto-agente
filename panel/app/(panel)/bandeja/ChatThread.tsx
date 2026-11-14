'use client';

// Hilo de una charla — conectado a GET /api/bandeja/<id> (H1.8, paneles). Compartido por la
// vista de escritorio (al lado de la lista) y la de mobile (/bandeja/charla). La bitácora va
// plegada y se abre desde la «i» (Burbuja.tsx); el mini resumen se ve al costado sin abrir
// nada. Tomar / Devolver a Lucía / Cerrar / Responder van contra /api/bandeja/<id>/... (H1.8,
// paneles, PROCESOS.md § 4 pasos 6 y 7): tomar y devolver solo valen si la charla no está
// cerrada; responder (mostrador_enviar) solo si está 'derivada' y hubo un mensaje del cliente
// en las últimas 24 hs — el 409 de la base explica el motivo exacto si no se puede.
//
// Mandar una foto (POST /api/bandeja/<id>/foto, multipart, mismas reglas que responder) pedido
// de Mateo 16/9, ítem 3: mismo botón que ya estaba pero desconectado.
//
// Ver y escuchar los adjuntos (pedido original de Mateo, 19/9 — logica lo marcó como backend
// listo y nunca conectado, auditoría del 22/9): cada mensaje trae `adjunto` cuando tiene uno
// (entrante o mandado desde acá), con su estado — ContenidoAdjunto (Adjunto.tsx) decide qué
// mostrar y pide la URL firmada de /api/medios/<id> recién al abrir la foto o darle play al
// audio.
//
// Pedido de Sofía (22/10): grabar y mandar audios desde acá (GrabarAudio.tsx, POST
// /api/bandeja/<id>/audio, mismas reglas que la foto) y respuestas rápidas con "/": al escribir
// "/" al principio o después de un espacio se abre la lista (Configuración › Respuestas rápidas)
// filtrada por lo que se sigue escribiendo; Enter/clic la inserta en el cuadro, no la manda.

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ContenidoAdjunto } from './Adjunto';
import { GrabarAudio } from './GrabarAudio';
import { BurbujaCliente, BurbujaLucia, BurbujaMostrador } from '@/components/ui-otto/Burbuja';
import { Cargando } from '@/components/ui-otto/Cargando';
import { EstadoError } from '@/components/ui-otto/EstadoError';
import { EstadoVacio } from '@/components/ui-otto/EstadoVacio';
import { IconFoto } from '@/components/nav/icons';
import { useUsuario } from '@/components/nav/UsuarioContext';
import { SONDEO_BANDEJA_MS, useDatos } from '@/components/api/useDatos';
import { useAccionesCharla } from '@/components/api/useAccionesCharla';
import { enviar } from '@/components/api/cliente';
import { fechaEnZona } from '@/lib/formato';
import { atajoEnCurso, filtrarRespuestas, insertarRespuesta, type RespuestaRapida } from '@/lib/respuestas-rapidas';
import type { Charla, MensajeCharla } from '@/lib/queries/bandeja';

// La ventana de WhatsApp se puede cerrar entre que se escribe un mensaje y que el worker lo
// toma (segundos después, paneles 0042/logica): el mensaje queda en la charla pero nunca sale.
// Misma recomendación que el 409 de mostrador_enviar (useAccionesCharla): escribirle al
// cliente desde otro número, solo cuando el motivo es la ventana cerrada.
function AvisoNoEnviado({ motivo }: { motivo: 'ventana_cerrada' | 'error_al_enviar' }) {
  return (
    <div className="mr-1 self-end text-right text-[14px] leading-[1.4] text-ladrillo md:text-[13px]">
      <div>No se pudo enviar.</div>
      {motivo === 'ventana_cerrada' && <div className="font-medium">Probá escribirle al cliente desde otro número.</div>}
    </div>
  );
}

// Sin webp: WhatsApp no lo acepta y las dos rutas de subida (acá y catalogo/EdicionModelo.tsx)
// ya lo rechazan del lado del servidor — ofrecerlo en el picker solo hace que la persona elija
// la foto y recién ahí se entere de que no sirve.
const TIPOS_FOTO_ACEPTADOS = 'image/jpeg,image/png';

// Con adjunto (audio o foto, de cualquier autor), ContenidoAdjunto arma la burbuja entera;
// si no, el texto tal cual lo arma textoDeMensaje.
function contenidoDeBurbuja(m: MensajeCharla) {
  return m.adjunto ? <ContenidoAdjunto mensajeId={m.id} adjunto={m.adjunto} /> : m.texto;
}

function separador(fecha: string) {
  // fechaEnZona(), no new Date().toISOString(): entre las 21:00 y la medianoche en Rosario
  // (ART, -03:00) la fecha UTC ya es la de mañana, y los mensajes de hoy quedaban separados
  // bajo el título equivocado.
  if (fecha === fechaEnZona()) return 'Hoy';
  return new Date(`${fecha}T00:00:00`).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' });
}

// Bitácora de la charla, a partir de eventos_agente (H1.11, logica): la forma exacta de
// `detalle` la define agente y todavía no está fijada, así que se muestra tal cual viene
// (el texto si es texto, o el JSON) en vez de inventarle un formato. Se cuelga del último
// mensaje de Lucía, no de uno en particular: no hay forma confiable de saber a qué mensaje
// exacto corresponde cada evento sin esa definición.
function bitacoraDe(charla: Charla) {
  if (charla.eventos.length === 0) return undefined;
  return {
    pasos: charla.eventos.map((e) => ({
      tipo: e.tipo === 'error' ? ('error' as const) : e.tipo === 'pensamiento' ? ('pensamiento' as const) : ('ok' as const),
      texto: typeof e.detalle === 'string' ? e.detalle : JSON.stringify(e.detalle),
      codigo: e.tipo === 'herramienta',
    })),
  };
}

function resumenDe(charla: Charla) {
  const barandilla = charla.eventos.find((e) => e.tipo === 'barandilla');
  if (barandilla) return { tono: 'ambar' as const, texto: typeof barandilla.detalle === 'string' ? barandilla.detalle : 'Barandilla' };
  const derivacion = charla.eventos.find((e) => e.tipo === 'derivacion');
  if (derivacion) return { tono: 'ladrillo' as const, texto: typeof derivacion.detalle === 'string' ? derivacion.detalle : 'Derivado' };
  return undefined;
}

export function ChatThread({ variante, conversacionId }: { variante: 'desktop' | 'mobile'; conversacionId: string | null }) {
  const compacto = variante === 'mobile';
  const esAdmin = useUsuario()?.rol === 'admin';
  const { datos: charla, cargando, error, recargar } = useDatos<Charla>(conversacionId ? `/api/bandeja/${conversacionId}` : null, { sondeoMs: SONDEO_BANDEJA_MS });
  const { enviando, error: errorAccion, motivo: motivoAccion, tomar, devolver, cerrar, responder, enviarFoto, enviarAudio, reabrir, toggleLucia, agregarEtiqueta, quitarEtiqueta } = useAccionesCharla(conversacionId);
  const [texto, setTexto] = useState('');
  const [avisoAudio, setAvisoAudio] = useState<string | null>(null);
  const [copiado, setCopiado] = useState(false);
  useEffect(() => {
    if (!copiado) return;
    const t = setTimeout(() => setCopiado(false), 1500);
    return () => clearTimeout(t);
  }, [copiado]);
  const { datos: rapidas } = useDatos<{ respuestas: RespuestaRapida[] }>(conversacionId ? '/api/configuracion/respuestas' : null);
  const [atajo, setAtajo] = useState<{ inicio: number; consulta: string; cursor: number } | null>(null);
  const [elegida, setElegida] = useState(0);
  const inputTextoRef = useRef<HTMLInputElement>(null);
  const [nuevaEtiqueta, setNuevaEtiqueta] = useState('');
  const [editandoEtiqueta, setEditandoEtiqueta] = useState(false);
  const inputFotoRef = useRef<HTMLInputElement>(null);
  const listaRef = useRef<HTMLDivElement>(null);
  const primeraCargaRef = useRef(true);
  const lecturaEnviada = useRef('');

  useEffect(() => {
    if (!charla || charla.id !== conversacionId) return;
    const mensajes = charla.mensajes.filter((m) => m.direccion === 'entrante').map((m) => m.id);
    if (!mensajes.length) return;
    const clave = `${charla.id}:${mensajes.join(',')}`;
    let enviandoLectura = false;
    const marcar = async () => {
      const el = listaRef.current;
      if (!el || el.offsetParent === null || document.visibilityState !== 'visible' ||
          el.scrollHeight - el.scrollTop - el.clientHeight > 80 ||
          lecturaEnviada.current === clave || enviandoLectura) return;
      enviandoLectura = true;
      try {
        const r = await enviar<{ marcados: number }>(`/api/bandeja/${charla.id}/leida`, 'POST', { mensajes });
        lecturaEnviada.current = clave;
        if (r.marcados > 0) window.dispatchEvent(new Event('bandeja-lectura'));
      } catch { /* Se reintenta al próximo sondeo: no ocultar pendientes si falló. */ }
      finally { enviandoLectura = false; }
    };
    const el = listaRef.current;
    const frame = requestAnimationFrame(() => { void marcar(); });
    el?.addEventListener('scroll', marcar);
    document.addEventListener('visibilitychange', marcar);
    window.addEventListener('focus', marcar);
    return () => { cancelAnimationFrame(frame); el?.removeEventListener('scroll', marcar); document.removeEventListener('visibilitychange', marcar); window.removeEventListener('focus', marcar); };
  }, [charla, conversacionId]);

  useEffect(() => {
    setTexto('');
    setNuevaEtiqueta('');
    setEditandoEtiqueta(false);
    primeraCargaRef.current = true;
  }, [conversacionId]);

  // Como cualquier chat: abrir una charla arranca en el mensaje más nuevo, y un mensaje
  // nuevo (propio o del sondeo) empuja para abajo solo si ya se estaba mirando el fondo —
  // si alguien se corrió para arriba a leer el historial, un mensaje entrante no lo interrumpe.
  useEffect(() => {
    const el = listaRef.current;
    if (!el || !charla) return;
    const alFondo = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (primeraCargaRef.current || alFondo) {
      el.scrollTo({ top: el.scrollHeight, behavior: primeraCargaRef.current ? 'auto' : 'smooth' });
    }
    primeraCargaRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [charla?.mensajes.length, conversacionId]);

  function irAlFondo() {
    listaRef.current?.scrollTo({ top: listaRef.current.scrollHeight, behavior: 'smooth' });
  }

  if (!conversacionId) return <div className="flex-1 bg-hueso" />;
  if (cargando && !charla) return <Cargando />;
  if (error) return <EstadoError mensaje={error} onReintentar={recargar} />;
  if (!charla) return null;

  const bitacora = bitacoraDe(charla);
  const resumen = resumenDe(charla);
  const ultimoLuciaId = [...charla.mensajes].reverse().find((m) => m.autor === 'lucia')?.id;

  async function onTomar() {
    if (await tomar()) recargar();
  }
  async function onDevolver() {
    if (await devolver()) recargar();
  }
  async function onCerrar() {
    if (await cerrar()) recargar();
  }
  async function onResponder() {
    const t = texto.trim();
    if (!t) return;
    if (await responder(t)) {
      setTexto('');
      recargar();
      irAlFondo();
    }
  }
  async function onReabrir() {
    if (await reabrir()) recargar();
  }
  const luciaActiva = charla.lucia_activa;
  async function onToggleLucia() {
    if (await toggleLucia(!luciaActiva)) recargar();
  }
  async function onAgregarEtiqueta() {
    const e = nuevaEtiqueta.trim();
    if (!e) { setEditandoEtiqueta(false); return; }
    setEditandoEtiqueta(false);
    setNuevaEtiqueta('');
    if (await agregarEtiqueta(e)) recargar();
  }
  async function onQuitarEtiqueta(e: string) {
    if (await quitarEtiqueta(e)) recargar();
  }

  async function onFotoElegida(e: React.ChangeEvent<HTMLInputElement>) {
    const archivo = e.target.files?.[0];
    e.target.value = ''; // permite volver a elegir el mismo archivo después
    if (!archivo) return;
    if (await enviarFoto(archivo)) {
      recargar();
      irAlFondo();
    }
  }

  async function onAudioListo(audio: Blob) {
    setAvisoAudio(null);
    if (await enviarAudio(audio)) {
      recargar();
      irAlFondo();
    }
  }

  const opciones = atajo ? filtrarRespuestas(rapidas?.respuestas ?? [], atajo.consulta) : [];
  function onCambioTexto(e: React.ChangeEvent<HTMLInputElement>) {
    setTexto(e.target.value);
    const cursor = e.target.selectionStart ?? e.target.value.length;
    const a = atajoEnCurso(e.target.value, cursor);
    setAtajo(a ? { ...a, cursor } : null);
    setElegida(0);
  }
  function insertar(r: RespuestaRapida) {
    if (!atajo) return;
    const n = insertarRespuesta(texto, atajo.cursor, atajo.inicio, r.texto);
    setTexto(n.texto);
    setAtajo(null);
    requestAnimationFrame(() => inputTextoRef.current?.setSelectionRange(n.cursor, n.cursor));
  }

  let fechaAnterior = '';

  return (
    // min-w-0: sin esto el texto truncado de abajo fija el ancho mínimo del hilo y la página desborda de costado.
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-hueso">
      <div className={`flex items-center gap-4 border-b border-borde bg-lino ${compacto ? 'p-3.5' : 'px-6 py-3.5'}`}>
        {compacto && (
          <Link href="/bandeja" aria-label="Volver a la bandeja" className="text-xl text-grafito">
            ‹
          </Link>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-2.5 overflow-hidden whitespace-nowrap">
            <span className="font-serif text-[17px] font-semibold">{charla.cliente.nombre}</span>
            {charla.cliente.telefono && charla.cliente.telefono !== charla.cliente.nombre && (
              <button
                type="button"
                onClick={() => navigator.clipboard?.writeText(charla.cliente.telefono.replace(/\D/g, '')).then(() => setCopiado(true), () => {})}
                title="Copiar el número"
                className="text-[14px] tabular-nums text-grafito underline decoration-dotted underline-offset-2 md:text-[13px]"
              >
                {copiado ? 'Copiado ✓' : charla.cliente.telefono}
              </button>
            )}
            {!compacto && charla.cliente.resumen && <span className="text-[14px] text-grafito md:text-[13px]">{charla.cliente.resumen}</span>}
          </div>
          {compacto ? (
            <div className="truncate text-[14px] text-grafito md:text-xs">
              {charla.cliente.resumen}
              {charla.cliente.email && ` · ${charla.cliente.email}`}
            </div>
          ) : (
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[14px] text-grafito md:text-xs">
              <span className="inline-block h-[7px] w-[7px] rounded-pill bg-noche" />
              La charla la tiene {charla.quien}
              {charla.cliente.email && <span className="ml-1">· {charla.cliente.email}</span>}
              {charla.cliente.etiqueta && <span className="ml-2 rounded-pill border border-borde px-2 py-0.5 text-[14px] md:text-[11px]">{charla.cliente.etiqueta}</span>}
              {charla.etiquetas.map((e) => (
                <span key={e} className="inline-flex items-center gap-0.5 rounded-pill border border-borde px-2 py-0.5 text-[14px] md:text-[11px]">
                  {e}
                  <button type="button" onClick={() => onQuitarEtiqueta(e)} className="ml-0.5 leading-none text-grafito hover:text-ladrillo" aria-label={`Quitar ${e}`}>×</button>
                </span>
              ))}
              {editandoEtiqueta ? (
                <input
                  autoFocus
                  type="text"
                  value={nuevaEtiqueta}
                  onChange={(ev) => setNuevaEtiqueta(ev.target.value)}
                  onKeyDown={(ev) => { if (ev.key === 'Enter') { ev.preventDefault(); onAgregarEtiqueta(); } if (ev.key === 'Escape') { setEditandoEtiqueta(false); setNuevaEtiqueta(''); } }}
                  onBlur={() => { if (!nuevaEtiqueta.trim()) setEditandoEtiqueta(false); }}
                  className="inline-block w-24 rounded-pill border border-borde bg-white px-2 py-0.5 text-[14px] focus:outline-none md:text-[11px]"
                  placeholder="Etiqueta…"
                />
              ) : (
                <button type="button" onClick={() => setEditandoEtiqueta(true)} className="rounded-pill border border-dashed border-[#C9C4B9] px-2 py-0.5 text-[14px] text-[#8A8578] hover:border-borde hover:text-grafito md:text-[11px]">
                  + Etiqueta
                </button>
              )}
            </div>
          )}
        </div>
        {!compacto ? (
          <>
            {esAdmin && (
              <Link href={`/clientes?id=${charla.cliente.id}`} className="flex-none rounded-otto border border-borde bg-lino px-3.5 py-2 text-[14px] font-medium md:text-[13.5px]">
                Ver ficha
              </Link>
            )}
            <button
              type="button"
              onClick={onToggleLucia}
              disabled={enviando}
              title={charla.lucia_activa ? 'Lucía está activa — hacé clic para pausarla' : 'Lucía está pausada — hacé clic para reactivarla'}
              className={`flex-none rounded-otto px-3.5 py-2 text-[14px] font-medium disabled:opacity-50 md:text-[13.5px] ${
                charla.lucia_activa
                  ? 'border border-borde bg-lino text-grafito'
                  : 'bg-cobre text-lino'
              }`}
            >
              {charla.lucia_activa ? 'Lucía activa' : 'Activar Lucía'}
            </button>
            {charla.estado !== 'cerrada' && (
              <button
                type="button"
                onClick={onCerrar}
                disabled={enviando}
                className="flex-none rounded-otto border border-borde bg-lino px-3.5 py-2 text-[14px] font-medium text-grafito disabled:opacity-50 md:text-[13.5px]"
              >
                Cerrar
              </button>
            )}
            {charla.estado === 'activa' && (
              <button type="button" onClick={onTomar} disabled={enviando} className="flex-none rounded-otto bg-cobre px-4 py-2 text-[14px] font-medium text-lino disabled:opacity-60 md:text-[13.5px]">
                Tomar la charla
              </button>
            )}
            {charla.estado === 'derivada' && (
              <button
                type="button"
                onClick={onDevolver}
                disabled={enviando}
                className="flex-none rounded-otto border border-cobre bg-lino px-3.5 py-2 text-[14px] font-medium text-cobre disabled:opacity-50 md:text-[13.5px]"
              >
                Devolver a Lucía
              </button>
            )}
            {charla.estado === 'cerrada' && (
              <button
                type="button"
                onClick={onReabrir}
                disabled={enviando}
                className="flex-none rounded-otto border border-cobre bg-lino px-3.5 py-2 text-[14px] font-medium text-cobre disabled:opacity-50 md:text-[13.5px]"
              >
                Retomar charla
              </button>
            )}
          </>
        ) : (
          <div className="flex flex-none items-center gap-2.5">
            <span className="rounded-pill bg-noche-suave px-2.5 py-[3px] text-[14px] font-medium text-noche md:text-[11.5px]">{charla.quien}</span>
            {charla.estado !== 'cerrada' && (
              <button type="button" onClick={onCerrar} disabled={enviando} className="text-[13px] font-medium text-ladrillo disabled:opacity-50">
                Cerrar
              </button>
            )}
          </div>
        )}
      </div>

      {compacto && (
        <div className="flex flex-wrap gap-2 border-b border-borde bg-lino p-3.5 pt-0">
          {esAdmin && (
            <Link href={`/clientes?id=${charla.cliente.id}`} className="flex-1 rounded-otto border border-borde bg-lino py-2 text-center text-[14px] font-medium md:text-[13px]">
              Ver ficha
            </Link>
          )}
          <button
            type="button"
            onClick={onToggleLucia}
            disabled={enviando}
            className={`flex-1 rounded-otto py-2 text-[14px] font-medium disabled:opacity-50 md:text-[13px] ${
              charla.lucia_activa
                ? 'border border-borde bg-lino text-grafito'
                : 'bg-cobre text-lino'
            }`}
          >
            {charla.lucia_activa ? 'Lucía activa' : 'Activar Lucía'}
          </button>
          {charla.estado === 'activa' && (
            <button type="button" onClick={onTomar} disabled={enviando} className="flex-1 rounded-otto bg-cobre py-2 text-[14px] font-medium text-lino disabled:opacity-60 md:text-[13px]">
              Tomar la charla
            </button>
          )}
          {charla.estado === 'derivada' && (
            <button
              type="button"
              onClick={onDevolver}
              disabled={enviando}
              className="flex-1 rounded-otto border border-cobre bg-lino py-2 text-[14px] font-medium text-cobre disabled:opacity-50 md:text-[13px]"
            >
              Devolver a Lucía
            </button>
          )}
          {charla.estado === 'cerrada' && (
            <button
              type="button"
              onClick={onReabrir}
              disabled={enviando}
              className="flex-1 rounded-otto border border-cobre bg-lino py-2 text-[14px] font-medium text-cobre disabled:opacity-50 md:text-[13px]"
            >
              Retomar charla
            </button>
          )}
        </div>
      )}

      <div ref={listaRef} className={`flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto bg-[#EFEAE2] ${compacto ? 'p-3' : 'px-10 py-5'}`}>
        {charla.mensajes.length === 0 ? (
          <EstadoVacio titulo="Todavía no hay mensajes" texto="Cuando el cliente escriba, los mensajes aparecen acá." />
        ) : (
          charla.mensajes.map((m) => {
            const nuevoDia = m.fecha !== fechaAnterior;
            fechaAnterior = m.fecha;
            const esUltimoLucia = m.id === ultimoLuciaId;
            return (
              <div key={m.id} className="contents">
                {!compacto && nuevoDia && <span className="my-1 self-center rounded-otto bg-lino px-3 py-1 text-xs text-grafito shadow-[0_1px_1px_rgba(23,26,31,.08)]">{separador(m.fecha)}</span>}
                {m.autor === 'cliente' ? (
                  <BurbujaCliente texto={contenidoDeBurbuja(m)} hora={m.hora} />
                ) : m.autor === 'mostrador' ? (
                  <BurbujaMostrador texto={contenidoDeBurbuja(m)} hora={m.hora} autor="Equipo" inicial="E" />
                ) : (
                  <BurbujaLucia texto={contenidoDeBurbuja(m)} hora={m.hora} resumen={esUltimoLucia ? resumen : undefined} bitacora={esUltimoLucia ? bitacora : undefined} />
                )}
                {m.no_enviado_motivo && <AvisoNoEnviado motivo={m.no_enviado_motivo} />}
              </div>
            );
          })
        )}
      </div>

      {avisoAudio && <div className={`text-[14px] text-ladrillo md:text-[13px] ${compacto ? 'px-3.5 pt-2' : 'px-6 pt-2'}`}>{avisoAudio}</div>}
      {errorAccion && (
        <div className={`text-[14px] text-ladrillo md:text-[13px] ${compacto ? 'px-3.5 pt-2' : 'px-6 pt-2'}`}>
          <div>{errorAccion}</div>
          {motivoAccion === 'ventana_cerrada' && <div className="mt-0.5 font-medium">Probá escribirle al cliente desde otro número.</div>}
        </div>
      )}

      <div className={`flex items-center gap-2.5 border-t border-borde bg-hueso ${compacto ? 'px-3.5 pb-[22px] pt-2.5' : 'px-6 py-3'}`}>
        <input ref={inputFotoRef} type="file" accept={TIPOS_FOTO_ACEPTADOS} className="hidden" onChange={onFotoElegida} />
        {!compacto ? (
          <>
            <button
              type="button"
              onClick={() => inputFotoRef.current?.click()}
              disabled={charla.estado !== 'derivada' || enviando}
              aria-label="Mandar una foto"
              className="flex h-[42px] w-[42px] flex-none items-center justify-center rounded-otto border border-borde disabled:opacity-45"
            >
              <IconFoto className="text-grafito" />
            </button>
            <GrabarAudio compacto={false} deshabilitado={charla.estado !== 'derivada' || enviando} onListo={onAudioListo} onAviso={setAvisoAudio} />
          </>
        ) : (
          <>
            <button type="button" onClick={() => inputFotoRef.current?.click()} disabled={charla.estado !== 'derivada' || enviando} aria-label="Mandar una foto" className="flex-none disabled:opacity-50">
              <IconFoto className="text-grafito" width={20} height={20} />
            </button>
            <GrabarAudio compacto deshabilitado={charla.estado !== 'derivada' || enviando} onListo={onAudioListo} onAviso={setAvisoAudio} />
          </>
        )}
        {charla.estado === 'derivada' ? (
          <div className="relative flex min-w-0 flex-1">
          {opciones.length > 0 && (
            <ul role="listbox" aria-label="Respuestas rápidas" className="absolute bottom-full left-0 right-0 z-10 mb-1.5 max-h-64 overflow-y-auto rounded-otto border border-borde bg-lino shadow-lg">
              {opciones.map((r, i) => (
                <li
                  key={r.id}
                  role="option"
                  aria-selected={i === elegida}
                  onMouseDown={(e) => { e.preventDefault(); insertar(r); }}
                  className={`cursor-pointer px-3 py-2 text-[14px] md:text-[13px] ${i === elegida ? 'bg-hueso' : ''}`}
                >
                  <span className="font-medium text-cobre">/{r.atajo}</span>
                  <span className="ml-2 text-grafito">{r.texto.length > 90 ? `${r.texto.slice(0, 90)}…` : r.texto}</span>
                </li>
              ))}
            </ul>
          )}
          <input
            ref={inputTextoRef}
            value={texto}
            onChange={onCambioTexto}
            onBlur={() => setAtajo(null)}
            onKeyDown={(e) => {
              if (opciones.length > 0) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  setElegida((i) => (i + (e.key === 'ArrowDown' ? 1 : opciones.length - 1)) % opciones.length);
                  return;
                }
                if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault();
                  insertar(opciones[Math.min(elegida, opciones.length - 1)]);
                  return;
                }
                if (e.key === 'Escape') {
                  setAtajo(null);
                  return;
                }
              }
              if (e.key === 'Enter') {
                e.preventDefault();
                onResponder();
              }
            }}
            disabled={enviando}
            placeholder="Escribí tu respuesta (/ para respuestas rápidas)"
            aria-label="Respuesta del equipo"
            className={`min-w-0 flex-1 border border-borde bg-lino outline-none focus:border-cobre disabled:bg-hueso disabled:text-[#8A8578] ${compacto ? 'rounded-pill px-3.5 py-2.5 text-[14px] md:text-[13.5px]' : 'rounded-pill px-4 py-2.5 text-sm'}`}
          />
          </div>
        ) : (
          <div
            className={`min-w-0 flex-1 truncate text-[#8A8D94] ${compacto ? 'rounded-pill px-3.5 py-2.5 text-[14px] md:text-[13.5px]' : 'rounded-pill px-4 py-2.5 text-sm'}`}
            style={{ background: '#F3F0EA', border: '1px solid #E6E1D8' }}
          >
            {charla.estado === 'cerrada' ? 'Esta charla está cerrada.' : 'Tomá la charla para responder.'}
          </div>
        )}
        {compacto ? (
          <button
            type="button"
            onClick={onResponder}
            disabled={charla.estado !== 'derivada' || !texto.trim() || enviando}
            aria-label="Enviar"
            className="flex h-[42px] w-[42px] flex-none items-center justify-center rounded-pill bg-cobre text-base text-lino disabled:bg-[#EFEBE3] disabled:text-[#8A8D94]"
          >
            ↑
          </button>
        ) : (
          <button
            type="button"
            onClick={onResponder}
            disabled={charla.estado !== 'derivada' || !texto.trim() || enviando}
            className="flex-none rounded-otto bg-cobre px-4 py-2.5 text-[14px] font-medium text-lino disabled:bg-cobre/50 md:text-[13.5px]"
          >
            Enviar
          </button>
        )}
      </div>
    </div>
  );
}
