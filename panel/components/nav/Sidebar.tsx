'use client';

// Sidebar de escritorio, 216px fijo. Puerto de Sidebar.dc.html. Visible desde
// md hacia arriba (ver app/(panel)/layout.tsx); en mobile la navegación
// principal la resuelve TabbarMobile + la hoja "Más". En el celular no se ve
// pero sigue en el DOM: los textos chicos llevan 14 px de base y el tamaño del
// canvas recién desde md (decisión de Mateo, 13/9).

import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { navVisibles } from './nav-items';
import { NAV_ICONS } from './icons';
import { Chip } from '../ui-otto/Chip';
import { crearClienteNavegador } from '@/lib/supabase/client';

type Usuario = { nombre: string; rol: string };

export function Sidebar({
  pendientes,
  usuario,
}: {
  pendientes?: number;
  usuario?: Usuario;
}) {
  const pathname = usePathname();
  const router = useRouter();

  async function salir() {
    await crearClienteNavegador().auth.signOut();
    router.push('/login');
    router.refresh();
  }

  // Rediseño (14/11): fondo azul noche y el menú agrupado por tema (Conversaciones, Agenda, Lucía, Ajustes).
  const visibles = navVisibles(usuario?.rol);
  const grupos = [...new Set(visibles.map((i) => i.grupo))];

  return (
    <aside className="hidden w-[232px] flex-none flex-col self-stretch bg-noche font-sans text-[#E9ECF1] md:flex">
      <div className="flex items-center gap-[11px] px-5 pb-5 pt-6">
        <Image src="/logo-otto.png" alt="Otto Su Misura" width={40} height={40} className="rounded-pill ring-2 ring-cobre" />
        <div>
          <div className="font-serif text-[17px] font-semibold tracking-[.01em] text-white">Otto Su Misura</div>
          <div className="mt-px text-[11.5px] text-[#AEB6C3]">Alquiler · España 764</div>
        </div>
      </div>

      <nav className="flex flex-col gap-5 px-3 py-1.5">
        {grupos.map((grupo) => (
          <div key={grupo} className="flex flex-col gap-0.5">
            {grupo !== 'Ajustes' && (
              <span className="px-3 pb-1 text-[11px] font-medium uppercase tracking-[.08em] text-[#8E98A8]">{grupo}</span>
            )}
            {visibles.filter((i) => i.grupo === grupo).map(({ key, href, label }) => {
              const activo = pathname?.startsWith(href);
              const Icon = NAV_ICONS[key];
              return (
                <Link
                  key={key}
                  href={href}
                  aria-current={activo ? 'page' : undefined}
                  className={`flex items-center gap-2.5 rounded-otto px-3 py-2.5 text-sm ${activo ? 'bg-[#2C3A51] font-medium text-white' : 'text-[#D5DAE2] hover:bg-[#26324A]'}`}
                >
                  <Icon />
                  <span>{label}</span>
                  {key === 'atencion' && (pendientes ?? 0) > 0 && (
                    <Chip bg="#A6473A" fg="#FFFFFF" className="ml-auto px-[7px] py-px text-[11px] font-semibold">
                      {pendientes}
                    </Chip>
                  )}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="flex-1" />

      <div className="flex items-center gap-2.5 border-t border-[#33425B] px-5 py-4">
        <div className="flex h-8 w-8 flex-none items-center justify-center rounded-pill bg-cobre-claro font-serif text-sm font-semibold text-cobre-oscuro">
          {(usuario?.nombre ?? 'Equipo').charAt(0).toUpperCase()}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium text-white">{usuario?.nombre ?? 'Equipo'}</div>
          <div className="text-[11px] text-[#AEB6C3]">{usuario?.rol === 'admin' ? 'Admin' : 'Equipo'}</div>
        </div>
        <button onClick={salir} className="text-[12px] text-[#AEB6C3] underline hover:text-white">
          Salir
        </button>
      </div>
    </aside>
  );
}
