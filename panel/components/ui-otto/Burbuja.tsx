'use client';

// Burbuja de mensaje — cliente · Lucía · mostrador. Ver DISENO.md § componentes, 3 y 4.
// La «i» de cada burbuja de Lucía es el gancho a la bitácora del turno
// (Bitacora.tsx): plegada por defecto, un clic la despliega debajo de la burbuja
// y otro la vuelve a plegar. Si el turno tuvo una barandilla, un error o una
// derivación, el mini resumen de una línea se ve al costado sin abrir nada.

import { useState, type ReactNode } from 'react';
import { Bitacora, type PasoBitacora } from './Bitacora';

export type ResumenTurno = {
  texto: string;
  /** Ámbar: barandilla o error. Ladrillo: derivación. */
  tono: 'ambar' | 'ladrillo';
};

export type BitacoraTurno = {
  pasos: PasoBitacora[];
  costo?: string;
  advertencias?: string[];
};

// La «i» mide 24 px en el celular (se toca con el dedo) y 16 px desde md, como en el canvas.
const CLASES_I =
  'absolute right-2 top-1.5 flex h-6 w-6 items-center justify-center rounded-pill text-[14px] font-semibold leading-none md:h-4 md:w-4 md:text-[10px]';

const TONO_RESUMEN: Record<ResumenTurno['tono'], string> = {
  ambar: 'bg-ambar-suave text-ambar',
  ladrillo: 'bg-ladrillo-suave text-ladrillo',
};

function MiniResumen({ resumen, className = '' }: { resumen: ResumenTurno; className?: string }) {
  return (
    <span
      className={`whitespace-nowrap rounded-bloque px-[9px] py-1 text-[14px] font-medium md:text-xs ${TONO_RESUMEN[resumen.tono]} ${className}`}
    >
      ⚠ {resumen.texto}
    </span>
  );
}

export function BurbujaCliente({ texto, hora }: { texto: ReactNode; hora: string }) {
  return (
    // Rediseño (14/11): al estilo WhatsApp, la hora adentro de la burbuja.
    <div className="max-w-[min(520px,78%)] self-start rounded-[2px_12px_12px_12px] bg-lino px-3 pb-1.5 pt-2 text-[15px] leading-[1.45] shadow-[0_1px_1px_rgba(23,26,31,.10)]">
      <div className="whitespace-pre-line">{texto}</div>
      <div className="mt-0.5 text-right text-[11px] tabular-nums text-grafito">{hora}</div>
    </div>
  );
}

export function BurbujaLucia({
  texto,
  hora,
  destacada = false,
  resumen,
  bitacora,
}: {
  texto: ReactNode;
  hora: string;
  /** true cuando el mensaje necesitó una herramienta/decisión especial (la «i» se ve en Cobre) */
  destacada?: boolean;
  /** mini resumen de una línea al costado de la burbuja; solo si el turno tuvo algo que avisar */
  resumen?: ResumenTurno;
  /** bitácora del turno; si no viene, la «i» no se puede abrir */
  bitacora?: BitacoraTurno;
}) {
  const [abierta, setAbierta] = useState(false);
  const puedeAbrir = Boolean(bitacora);

  return (
    <div className="flex max-w-[640px] flex-col items-end self-end">
      {/* A 390 no hay lugar al costado: el mini resumen va arriba de la burbuja, en una línea. */}
      {resumen && <MiniResumen resumen={resumen} className="mb-1 mr-8 md:hidden" />}
      <div className="flex items-start gap-2.5">
        {resumen && <MiniResumen resumen={resumen} className="mt-2 hidden md:inline-block" />}
        <div className="flex max-w-[520px] items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="relative rounded-[12px_2px_12px_12px] bg-cobre-claro px-3 pb-1.5 pt-2 pr-9 text-[15px] leading-[1.45] shadow-[0_1px_1px_rgba(23,26,31,.10)] md:pr-8">
              <div className="mb-0.5 text-[12px] font-semibold text-cobre-oscuro">Lucía</div>
              <div className="whitespace-pre-line">{texto}</div>
              <div className="mt-0.5 text-right text-[11px] tabular-nums text-grafito">{hora}</div>
              {puedeAbrir ? (
                <button
                  type="button"
                  onClick={() => setAbierta((a) => !a)}
                  aria-expanded={abierta}
                  aria-label={abierta ? 'Plegar la bitácora del turno' : 'Ver la bitácora del turno'}
                  className={`${CLASES_I} cursor-pointer ${destacada ? 'bg-cobre text-lino' : 'border border-[#C6CBD4] text-grafito'}`}
                >
                  i
                </button>
              ) : (
                // Sin bitácora cargada la «i» es solo la marca visual del canvas: no se puede abrir.
                <span aria-hidden className={`${CLASES_I} ${destacada ? 'bg-cobre text-lino' : 'border border-[#C6CBD4] text-grafito'}`}>
                  i
                </span>
              )}
            </div>
            {abierta && bitacora && (
              <div className="mt-2">
                <Bitacora pasos={bitacora.pasos} costo={bitacora.costo} advertencias={bitacora.advertencias} />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function BurbujaMostrador({
  texto,
  hora,
  autor,
  inicial,
}: {
  texto: ReactNode;
  hora: string;
  autor: string;
  inicial: string;
}) {
  return (
    <div className="max-w-[min(520px,78%)] self-end rounded-[12px_2px_12px_12px] border border-[#DCE2EA] bg-noche-suave px-3 pb-1.5 pt-2 text-[15px] leading-[1.45] shadow-[0_1px_1px_rgba(23,26,31,.10)]" data-inicial={inicial}>
      <div className="mb-0.5 text-[12px] font-semibold text-noche">{autor} · mostrador</div>
      <div className="whitespace-pre-line">{texto}</div>
      <div className="mt-0.5 text-right text-[11px] tabular-nums text-grafito">{hora}</div>
    </div>
  );
}
