'use client';

import Image from 'next/image';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BellRing,
  Expand,
  Monitor,
  RotateCcw,
  Sun,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { api, mensajeError } from '@/lib/api';
import type { TvLlamado, TvResumen } from '@/lib/types';
import { useKeepAwake } from '@/lib/use-keep-awake';

// Se consulta con frecuencia para que todas las TV detecten el llamado antes
// de la hora programada de audio y puedan reproducirlo sincronizadas.
const POLL_MS = 1000;
const PAUSA_ENTRE_LLAMADOS_MS = 5000;
// Margen para que todas las TV reciban el llamado antes de reproducirlo.
const BUFFER_SINCRONIA_MS = 4000;
const CLAVE_VOZ = 'sisbenagil.tv.voz';

interface AnuncioPendiente {
  turno: TvLlamado;
  /** Hora local (epoch) en la que debe comenzar la campana y la locución. */
  programadoEn: number;
}

function esperar(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

const ESTILO_PRIORIDAD: Record<
  number,
  { badge: string; barra: string }
> = {
  1: { badge: 'bg-brand text-white', barra: 'bg-brand' },
  2: { badge: 'bg-slate-600 text-white', barra: 'bg-slate-400' },
  3: { badge: 'bg-amber-500 text-slate-950', barra: 'bg-amber-400' },
};

function hora(date: Date): string {
  return date
    .toLocaleTimeString('es-CO', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    })
    .replace(/\s?([ap])\.\s?m\./i, (_texto, periodo: string) =>
      ` ${periodo.toLowerCase()}.m.`,
    );
}

function fechaLarga(date: Date): string {
  const texto = date.toLocaleDateString('es-CO', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return texto.charAt(0).toUpperCase() + texto.slice(1);
}

function clave(t: TvLlamado): string {
  return `${t.turnoId}:${t.llamados}:${t.fechaLlamado}`;
}

const UNIDADES = [
  'cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho',
  'nueve', 'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis',
  'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidós',
  'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete',
  'veintiocho', 'veintinueve',
];

const DECENAS = [
  '', '', 'veinte', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta',
  'ochenta', 'noventa',
];

const CENTENAS = [
  '', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos',
  'seiscientos', 'setecientos', 'ochocientos', 'novecientos',
];

const PREFIJOS_HABLADOS: Record<string, string> = {
  GN: 'G N',
  PR: 'P R',
  JR: 'J R',
};

/** Número natural en palabras para que no se lea dígito por dígito. */
function numeroEnPalabras(valor: number): string {
  const n = Math.trunc(Math.abs(valor));
  if (!Number.isFinite(n)) {
    return String(valor);
  }
  if (n < 30) {
    return UNIDADES[n];
  }
  if (n < 100) {
    const decena = Math.floor(n / 10);
    const unidad = n % 10;
    return unidad === 0 ? DECENAS[decena] : `${DECENAS[decena]} y ${UNIDADES[unidad]}`;
  }
  if (n === 100) {
    return 'cien';
  }
  if (n < 1000) {
    const centena = Math.floor(n / 100);
    const resto = n % 100;
    return resto === 0
      ? CENTENAS[centena]
      : `${CENTENAS[centena]} ${numeroEnPalabras(resto)}`;
  }
  if (n < 1000000) {
    const miles = Math.floor(n / 1000);
    const resto = n % 1000;
    const prefijo = miles === 1 ? 'mil' : `${numeroEnPalabras(miles)} mil`;
    return resto === 0 ? prefijo : `${prefijo} ${numeroEnPalabras(resto)}`;
  }
  return n.toLocaleString('es-CO');
}

/** Convierte "GN-010" en "G N diez" para que la voz lo pronuncie bien. */
function codigoHablado(codigo: string): string {
  const coincidencia = codigo.trim().match(/^([A-Za-zÁÉÍÓÚÜÑ]+)\s*-\s*(\d+)$/);
  if (!coincidencia) {
    return codigo.replace(/-/g, ' ').trim();
  }
  const prefijo = coincidencia[1].toUpperCase();
  const prefijoHablado = PREFIJOS_HABLADOS[prefijo] ?? prefijo.split('').join(' ');
  return `${prefijoHablado} ${numeroEnPalabras(Number(coincidencia[2]))}`;
}

/** Nombre en formato natural para que la síntesis de voz no lo lea entrecortado. */
function nombreHablado(nombre?: string | null): string {
  const limpio = (nombre ?? '')
    .replace(/[._]+/g, ' ')
    .replace(/\s*-\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!limpio) {
    return '';
  }
  return limpio
    .toLocaleLowerCase('es-CO')
    .replace(
      /(^|[\s'’])([a-záéíóúüñ])/g,
      (_, separador: string, letra: string) =>
        `${separador}${letra.toLocaleUpperCase('es-CO')}`,
    );
}

/** Número de la ventanilla ("V1", "Ventanilla 1") en palabras. */
function numeroVentanillaHablado(turno: TvLlamado): string | null {
  for (const fuente of [turno.ventanillaCodigo, turno.ventanilla]) {
    const coincidencia = fuente?.match(/(\d+)(?!.*\d)/);
    if (coincidencia) {
      return numeroEnPalabras(Number(coincidencia[1]));
    }
  }
  return null;
}

function destinoHablado(turno: TvLlamado): string {
  const numero = numeroVentanillaHablado(turno);
  if (numero) {
    return `Diríjase a ventanilla número ${numero}.`;
  }
  const nombre = nombreHablado(turno.ventanilla);
  return nombre ? `Diríjase a ${nombre}.` : 'Diríjase a la ventanilla asignada.';
}

function estilo(prioridad: number) {
  return ESTILO_PRIORIDAD[prioridad] ?? ESTILO_PRIORIDAD[2];
}

export default function TvPage() {
  const [resumen, setResumen] = useState<TvResumen | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ahora, setAhora] = useState<Date | null>(null);
  const [vozActiva, setVozActiva] = useState(true);
  const [audioListo, setAudioListo] = useState(false);
  const [preferenciaLeida, setPreferenciaLeida] = useState(false);
  const [soportado, setSoportado] = useState(true);

  const audioRef = useRef<AudioContext | null>(null);
  const vozRef = useRef(true);
  const audioListoRef = useRef(false);
  const vistosRef = useRef<Set<string>>(new Set());
  const inicializadoRef = useRef(false);
  const vocesRef = useRef<SpeechSynthesisVoice[]>([]);
  const resumenRef = useRef<TvResumen | null>(null);
  const colaAnunciosRef = useRef<AnuncioPendiente[]>([]);
  const anunciandoRef = useRef(false);
  const desfaseServidorRef = useRef(0);
  const generacionAnunciosRef = useRef(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const {
    soportado: wakeSoportado,
    activo: pantallaActiva,
    respaldo: pantallaRespaldo,
    error: wakeError,
    solicitar: activarPantalla,
  } = useKeepAwake(videoRef);

  // El sonido queda activo por defecto y recuerda la preferencia del operador.
  useEffect(() => {
    try {
      if (localStorage.getItem(CLAVE_VOZ) === '0') {
        setVozActiva(false);
        vozRef.current = false;
      }
    } catch {
      // sin localStorage
    }
    setPreferenciaLeida(true);
  }, []);

  useEffect(() => {
    if (!preferenciaLeida) {
      return;
    }
    vozRef.current = vozActiva;
    try {
      localStorage.setItem(CLAVE_VOZ, vozActiva ? '1' : '0');
    } catch {
      // sin persistencia
    }
  }, [vozActiva, preferenciaLeida]);

  useEffect(() => {
    resumenRef.current = resumen;
  }, [resumen]);

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setSoportado(false);
      return;
    }
    const cargarVoces = () => {
      vocesRef.current = window.speechSynthesis.getVoices();
    };
    cargarVoces();
    window.speechSynthesis.addEventListener('voiceschanged', cargarVoces);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', cargarVoces);
  }, []);

  // Reloj de la pantalla.
  useEffect(() => {
    const tick = () => setAhora(new Date());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  /** Campana fuerte de dos tonos antes de cada anuncio. */
  const campana = useCallback(async () => {
    try {
      const ctx = audioRef.current ?? new window.AudioContext();
      audioRef.current = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const inicio = ctx.currentTime;
      [0, 0.3].forEach((offset, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = i === 0 ? 880 : 1175;
        gain.gain.setValueAtTime(0.0001, inicio + offset);
        gain.gain.exponentialRampToValueAtTime(0.85, inicio + offset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, inicio + offset + 0.26);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(inicio + offset);
        osc.stop(inicio + offset + 0.28);
      });
    } catch {
      // El navegador puede bloquear el audio hasta que haya interacción.
    }
  }, []);

  const hablar = useCallback((texto: string) => {
    return new Promise<void>((resolve) => {
      if (!('speechSynthesis' in window)) {
        resolve();
        return;
      }

      const synth = window.speechSynthesis;
      const utterance = new SpeechSynthesisUtterance(texto);
      utterance.lang = 'es-CO';
      // Velocidad normal, manteniendo claros los nombres y números.
      utterance.rate = 1;
      utterance.pitch = 1;
      utterance.volume = 1;
      // Se conserva la primera voz española del navegador, la misma que se
      // usaba antes de los cambios de pronunciación.
      const voces = vocesRef.current.length > 0 ? vocesRef.current : synth.getVoices();
      const voz = voces.find((v) => v.lang.toLowerCase().startsWith('es'));
      if (voz) {
        utterance.voice = voz;
      }

      let terminado = false;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const finalizar = () => {
        if (terminado) {
          return;
        }
        terminado = true;
        if (timeout) {
          globalThis.clearTimeout(timeout);
        }
        resolve();
      };

      timeout = globalThis.setTimeout(
        finalizar,
        Math.max(15000, texto.length * 120),
      );
      utterance.onend = finalizar;
      utterance.onerror = finalizar;

      try {
        synth.speak(utterance);
      } catch {
        finalizar();
      }
    });
  }, []);

  const anunciarTurno = useCallback(
    async (turno: TvLlamado) => {
      const codigo = codigoHablado(turno.codigo);
      const nombre = nombreHablado(turno.nombrePersona);
      const destino = destinoHablado(turno);
      const mensaje = nombre
        ? `Turno ${codigo}. ${nombre}. ${destino}`
        : `Turno ${codigo}. ${destino}`;

      await campana();
      await esperar(650);
      await hablar(`${mensaje} Repito. ${mensaje}`);
    },
    [campana, hablar],
  );

  const procesarAnuncios = useCallback(
    async function procesar() {
      if (anunciandoRef.current) {
        return;
      }

      anunciandoRef.current = true;
      const generacion = generacionAnunciosRef.current;
      try {
        while (vozRef.current && generacion === generacionAnunciosRef.current) {
          const anuncio = colaAnunciosRef.current.shift();
          if (!anuncio) {
            break;
          }

          // Todas las TV calculan la misma hora objetivo con la hora del
          // servidor, así reproducen el mismo llamado al mismo tiempo.
          const esperaHasta = anuncio.programadoEn - Date.now();
          if (esperaHasta > 0) {
            await esperar(esperaHasta);
          }
          if (!vozRef.current || generacion !== generacionAnunciosRef.current) {
            break;
          }

          await anunciarTurno(anuncio.turno);
          if (!vozRef.current || generacion !== generacionAnunciosRef.current) {
            break;
          }
          // Deja pasar 5 segundos antes de tomar el siguiente llamado.
          await esperar(PAUSA_ENTRE_LLAMADOS_MS);
        }
      } catch {
        // Si una locución falla, no se bloquean los llamados siguientes.
      } finally {
        anunciandoRef.current = false;
        if (vozRef.current && colaAnunciosRef.current.length > 0) {
          void procesar();
        }
      }
    },
    [anunciarTurno],
  );

  const encolarAnuncios = useCallback(
    (llamados: TvLlamado[]) => {
      if (!vozRef.current || llamados.length === 0) {
        return;
      }

      const desfase = desfaseServidorRef.current;
      const anuncios = llamados.map((turno) => {
        const fecha = Date.parse(turno.fechaLlamado);
        const base = Number.isFinite(fecha) ? fecha : Date.now();
        return {
          turno,
          programadoEn: base + BUFFER_SINCRONIA_MS - desfase,
        };
      });
      colaAnunciosRef.current.push(...anuncios);
      void procesarAnuncios();
    },
    [procesarAnuncios],
  );

  const cargar = useCallback(async () => {
    try {
      const inicioPeticion = Date.now();
      const data = await api.tv();
      const finPeticion = Date.now();
      setResumen(data);
      setError(null);

      // La hora del servidor permite compensar relojes desfasados entre las
      // TV. Se usa el punto medio de la petición para descontar la latencia
      // de red y que ambas calculen casi la misma hora objetivo.
      const servidorMs = Date.parse(data.actualizado);
      if (Number.isFinite(servidorMs)) {
        desfaseServidorRef.current =
          servidorMs - (inicioPeticion + finPeticion) / 2;
      }

      if (!inicializadoRef.current) {
        data.llamados.forEach((t) => vistosRef.current.add(clave(t)));
        inicializadoRef.current = true;
        return;
      }

      const nuevos = data.llamados
        .filter((t) => !vistosRef.current.has(clave(t)))
        .sort(
          (a, b) =>
            new Date(a.fechaLlamado).getTime() - new Date(b.fechaLlamado).getTime(),
        );

      nuevos.forEach((t) => vistosRef.current.add(clave(t)));

      if (vozRef.current && nuevos.length > 0) {
        encolarAnuncios(nuevos);
      }
    } catch (e) {
      setError(mensajeError(e));
    }
  }, [encolarAnuncios]);

  useEffect(() => {
    let cancelado = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    // Encadena las consultas: evita solicitudes simultáneas si el backend
    // tarda en responder y mantiene el intervalo de un segundo.
    const ciclo = async () => {
      if (cancelado) {
        return;
      }
      await cargar();
      if (!cancelado) {
        timer = setTimeout(ciclo, POLL_MS);
      }
    };

    void ciclo();
    return () => {
      cancelado = true;
      if (timer) {
        clearTimeout(timer);
      }
    };
  }, [cargar]);

  /**
   * Desbloquea el audio del navegador. Se intenta al cargar y en la primera
   * interacción (toque o tecla), porque los navegadores exigen un gesto.
   */
  const desbloquearAudio = useCallback(() => {
    if (audioListoRef.current) {
      return;
    }

    try {
      const ctx = audioRef.current ?? new window.AudioContext();
      audioRef.current = ctx;
      if (ctx.state === 'suspended') {
        void ctx
          .resume()
          .then(() => {
            if (ctx.state === 'running') {
              audioListoRef.current = true;
              setAudioListo(true);
            }
          })
          .catch(() => {
            // el navegador aún no permite audio
          });
      } else if (ctx.state === 'running') {
        audioListoRef.current = true;
        setAudioListo(true);
      }
    } catch {
      // sin AudioContext
    }

    if ('speechSynthesis' in window) {
      const warmup = new SpeechSynthesisUtterance('Listo');
      warmup.lang = 'es-CO';
      warmup.volume = 0;
      warmup.onstart = () => {
        audioListoRef.current = true;
        setAudioListo(true);
      };
      window.speechSynthesis.speak(warmup);
    }
  }, []);

  // Intenta habilitar el audio al cargar y con cualquier toque/tecla.
  useEffect(() => {
    if (!preferenciaLeida) {
      return;
    }
    if (vozRef.current) {
      desbloquearAudio();
    }
    const alInteractuar = () => {
      if (vozRef.current) {
        desbloquearAudio();
      }
    };
    window.addEventListener('pointerdown', alInteractuar);
    window.addEventListener('keydown', alInteractuar);
    return () => {
      window.removeEventListener('pointerdown', alInteractuar);
      window.removeEventListener('keydown', alInteractuar);
    };
  }, [preferenciaLeida, desbloquearAudio]);

  const encenderVoz = useCallback(
    (anunciarUltimo: boolean) => {
      setVozActiva(true);
      vozRef.current = true;
      desbloquearAudio();
      if (anunciarUltimo) {
        const ultimo = resumenRef.current?.llamados[0];
        if (ultimo) {
          encolarAnuncios([ultimo]);
        } else {
          void campana();
        }
      }
    },
    [campana, desbloquearAudio, encolarAnuncios],
  );

  const silenciar = useCallback(() => {
    generacionAnunciosRef.current += 1;
    colaAnunciosRef.current = [];
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setVozActiva(false);
    vozRef.current = false;
  }, []);

  const repetir = useCallback(() => {
    const ultimo = resumenRef.current?.llamados[0];
    if (!ultimo) {
      return;
    }
    if (!vozRef.current) {
      setVozActiva(true);
      vozRef.current = true;
    }
    desbloquearAudio();
    encolarAnuncios([ultimo]);
  }, [desbloquearAudio, encolarAnuncios]);

  const pantallaCompleta = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void document.documentElement.requestFullscreen?.();
    }
  }, []);

  const ultimo = resumen?.llamados[0] ?? null;
  const anteriores = resumen?.llamados.slice(1) ?? [];

  return (
    <div className="tv-screen flex select-none flex-col bg-slate-950 text-white">
      <video
        ref={videoRef}
        muted
        loop
        playsInline
        preload="auto"
        aria-hidden
        tabIndex={-1}
        className="pointer-events-none fixed bottom-0 right-0 h-px w-px opacity-[0.01]"
      >
        <source src="/tv/keep-awake.webm" type="video/webm" />
        <source src="/tv/keep-awake.mp4" type="video/mp4" />
      </video>

      <header className="tv-header tv-safe-x flex shrink-0 flex-wrap items-center justify-between gap-3 md:gap-5">
        <div className="flex min-w-0 items-center gap-3 md:gap-4">
          <span className="tv-logo flex shrink-0 items-center justify-center rounded-2xl bg-white p-1.5 shadow-lg shadow-black/40 ring-1 ring-white/20">
            <Image
              src="/logos/digiturnos-icon.svg"
              alt=""
              aria-hidden
              width={512}
              height={512}
              priority
              unoptimized
              className="h-full w-full object-contain"
            />
          </span>
          <div className="min-w-0">
            <p className="tv-brand font-black leading-none tracking-tight">
              Sisbén<span className="text-brand">Ágil</span>
            </p>
            <p className="tv-brand-subtitle mt-1 font-bold uppercase tracking-[0.32em] text-white/50">
              Turnos SISBÉN
            </p>
          </div>
        </div>

        <div className="order-3 w-full text-center sm:order-none sm:w-auto sm:text-right">
          <p className="tv-clock font-mono font-black leading-none tabular-nums">
            {ahora ? hora(ahora) : '--:--:--'}
          </p>
          <p className="tv-clock-date mt-1 font-semibold text-white/50">
            {ahora ? fechaLarga(ahora) : ''}
          </p>
        </div>

        <div className="tv-header-controls flex items-center gap-2">
          <span
            className={`tv-control-button inline-flex items-center gap-1.5 whitespace-nowrap rounded-full font-bold ${
              !soportado
                ? 'bg-rose-500/15 text-rose-300'
                : !vozActiva
                  ? 'bg-white/5 text-white/40'
                  : audioListo
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-amber-500/15 text-amber-300'
            }`}
          >
            <Volume2 aria-hidden />
            {!soportado
              ? 'Sin voz'
              : !vozActiva
                ? 'Silenciado'
                : audioListo
                  ? 'Sonido activo'
                  : 'Toque para sonido'}
          </span>
          <button
            type="button"
            onClick={() => void activarPantalla()}
            className={`tv-control-icon inline-flex items-center justify-center rounded-full border transition ${
              pantallaActiva
                ? 'border-emerald-400/30 bg-emerald-500/15 text-emerald-400'
                : pantallaRespaldo
                  ? 'border-amber-400/30 bg-amber-500/15 text-amber-300'
                  : 'border-white/15 bg-white/5 text-white/50 hover:bg-white/10'
            }`}
            aria-label={
              pantallaActiva
                ? 'Pantalla activa'
                : pantallaRespaldo
                  ? 'Protección de pantalla con respaldo'
                  : 'Activar protección de pantalla'
            }
            title={
              wakeError ??
              (pantallaActiva
                ? 'La TV no se apagará mientras esta vista esté abierta'
                : pantallaRespaldo
                  ? 'Protección activa mediante video de respaldo'
                  : wakeSoportado
                    ? 'Presione para mantener la pantalla activa'
                    : 'Este navegador no soporta la protección; configure la TV para evitar el apagado automático')
            }
          >
            <Sun aria-hidden />
          </button>
          <button
            type="button"
            onClick={repetir}
            disabled={!ultimo}
            className="tv-control-button inline-flex items-center gap-2 whitespace-nowrap rounded-full border border-white/15 bg-white/5 font-bold text-white/80 transition hover:bg-white/10 disabled:opacity-40"
          >
            <RotateCcw aria-hidden />
            Repetir
          </button>
          <button
            type="button"
            onClick={vozActiva ? silenciar : () => encenderVoz(true)}
            className="tv-control-button inline-flex items-center gap-2 whitespace-nowrap rounded-full border border-white/15 bg-white/5 font-bold text-white/80 transition hover:bg-white/10"
          >
            {vozActiva ? (
              <>
                <VolumeX aria-hidden />
                Silenciar
              </>
            ) : (
              <>
                <Volume2 aria-hidden />
                Activar voz
              </>
            )}
          </button>
          <button
            type="button"
            onClick={pantallaCompleta}
            className="tv-control-icon inline-flex items-center justify-center rounded-full border border-white/15 bg-white/5 text-white/80 transition hover:bg-white/10"
            aria-label="Pantalla completa"
          >
            <Expand aria-hidden />
          </button>
        </div>
      </header>

      {vozActiva && !audioListo && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[clamp(2.5rem,6vmin,4rem)] z-50 flex justify-center px-3">
          {soportado ? (
            <button
              type="button"
              onClick={desbloquearAudio}
              className="tv-audio-hint pointer-events-auto inline-flex max-w-[92vw] items-center justify-center gap-2 rounded-2xl bg-amber-400/95 text-center font-black text-slate-950 shadow-2xl ring-1 ring-black/20 transition hover:bg-amber-300"
            >
              <Volume2 className="shrink-0" aria-hidden />
              Presione OK para habilitar el sonido
            </button>
          ) : (
            <p className="tv-audio-hint pointer-events-auto max-w-[92vw] rounded-2xl bg-rose-600/95 text-center font-bold text-white shadow-2xl">
              Este navegador no soporta la voz. Use Chrome o Edge.
            </p>
          )}
        </div>
      )}

      {!vozActiva && soportado && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[clamp(2.5rem,6vmin,4rem)] z-50 flex justify-center px-3">
          <button
            type="button"
            onClick={() => encenderVoz(true)}
            className="tv-audio-hint pointer-events-auto inline-flex max-w-[92vw] items-center justify-center gap-2 rounded-2xl bg-slate-800/95 text-center font-bold text-white/80 shadow-2xl ring-1 ring-white/15 transition hover:bg-slate-700"
          >
            <Volume2 className="shrink-0" aria-hidden />
            Sonido silenciado · Presione OK para activarlo
          </button>
        </div>
      )}

      <main className="tv-main tv-safe-x mx-auto w-full max-w-[3200px]">
        <section className="tv-card relative flex min-h-0 flex-col justify-center overflow-hidden border border-white/10 bg-gradient-to-br from-slate-900 via-slate-900 to-slate-800 shadow-2xl">
          <div className="absolute inset-x-0 top-0 h-1.5 bg-gradient-to-r from-brand via-amber-400 to-brand" />

          {ultimo ? (
            <>
              <div className="flex flex-wrap items-center gap-3">
                <span className="tv-label inline-flex items-center gap-2 whitespace-nowrap rounded-full bg-white/10 px-4 py-2 font-black uppercase tracking-[0.25em] text-white/70">
                  <BellRing aria-hidden />
                  Último llamado
                </span>
                <span
                  className={`tv-label whitespace-nowrap rounded-full px-4 py-2 font-black uppercase tracking-wide ${estilo(ultimo.prioridad).badge}`}
                >
                  {ultimo.prioridadEtiqueta}
                </span>
              </div>

              <p className="tv-code mt-[clamp(0.5rem,2vmin,1.5rem)] whitespace-nowrap font-black tracking-tighter">
                {ultimo.codigo}
              </p>

              <p className="tv-label mt-[clamp(0.75rem,2.5vmin,1.5rem)] font-black uppercase tracking-[0.22em] text-white/40">
                Nombre y apellido
              </p>
              <p className="tv-name mt-1 break-words font-black text-white">
                {ultimo.nombrePersona ?? 'Sin identificación'}
              </p>

              <p className="tv-window-label mt-[clamp(0.5rem,2vmin,1.5rem)] font-bold text-white/60">
                Pase a
              </p>
              <p className="tv-window font-black text-white">{ultimo.ventanilla}</p>

              <div className="tv-meta mt-[clamp(0.5rem,2vmin,1.5rem)] flex flex-wrap items-center gap-x-6 gap-y-2 font-semibold text-white/50">
                <span>Llamado a las {hora(new Date(ultimo.fechaLlamado))}</span>
                {ultimo.llamados > 1 && <span>{ultimo.llamados} llamados</span>}
              </div>
            </>
          ) : (
            <div className="text-center">
              <Monitor
                className="mx-auto h-[clamp(3rem,14vmin,7rem)] w-[clamp(3rem,14vmin,7rem)] text-white/20"
                aria-hidden
              />
              <p className="tv-empty-title mt-6 font-black">Esperando llamados</p>
              <p className="tv-empty-text mt-3 text-white/50">
                Los turnos aparecerán automáticamente en esta pantalla.
              </p>
            </div>
          )}
        </section>

        <aside className="tv-aside flex min-h-0 flex-col gap-[clamp(0.5rem,1.5vmin,1rem)]">
          <div className="tv-status flex items-center justify-between border border-white/10 bg-white/5">
            <div className="flex items-center gap-3">
              <span className="tv-status-icon flex items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-400">
                <Users className="h-[55%] w-[55%]" aria-hidden />
              </span>
              <div>
                <p className="tv-label font-bold uppercase tracking-wide text-white/50">En espera</p>
                <p className="tv-status-value font-black">{resumen?.enEspera ?? 0}</p>
              </div>
            </div>
            <div className="text-right">
              <p className="tv-label font-bold uppercase tracking-wide text-white/50">Conexión</p>
              <span
                className={`tv-meta inline-flex items-center gap-1 font-bold ${
                  error ? 'text-rose-400' : 'text-emerald-400'
                }`}
              >
                {error ? (
                  <WifiOff aria-hidden />
                ) : (
                  <Wifi aria-hidden />
                )}
                {error ? 'Sin conexión' : 'En línea'}
              </span>
            </div>
          </div>

          <div className="tv-history-panel flex min-h-0 flex-1 flex-col border border-white/10 bg-white/5">
            <h2 className="tv-label font-black uppercase tracking-[0.2em] text-white/50">
              Llamados anteriores
            </h2>
            <div className="mt-[clamp(0.5rem,1.5vmin,1rem)] min-h-0 flex-1 space-y-[clamp(0.4rem,1.2vmin,0.75rem)] overflow-y-auto pr-1">
              {anteriores.map((turno) => (
                <div
                  key={clave(turno)}
                  className="tv-history-item flex items-center justify-between gap-4 rounded-2xl bg-slate-900/80 ring-1 ring-white/5"
                >
                  <div className="flex min-w-0 items-center gap-3 md:gap-4">
                    <span
                      className={`h-[clamp(2rem,5vmin,3rem)] w-1.5 shrink-0 rounded-full ${estilo(turno.prioridad).barra}`}
                      aria-hidden
                    />
                    <div className="min-w-0">
                      <p className="tv-history-code font-mono font-black leading-none">
                        {turno.codigo}
                      </p>
                      <p className="tv-history-name mt-1 break-words font-bold leading-snug text-white/90">
                        {turno.nombrePersona ?? 'Sin identificación'}
                      </p>
                      <p className="tv-history-window mt-1 font-semibold text-white/65">
                        {turno.ventanilla}
                      </p>
                    </div>
                  </div>
                  <span className="tv-history-time shrink-0 font-bold text-white/40">
                    {hora(new Date(turno.fechaLlamado))}
                  </span>
                </div>
              ))}
              {anteriores.length === 0 && (
                <p className="tv-meta py-8 text-center font-semibold text-white/40">
                  Aún no hay otros llamados.
                </p>
              )}
            </div>
          </div>

          {error && (
            <p className="tv-meta rounded-2xl bg-rose-500/10 px-4 py-3 font-semibold text-rose-300">
              {error}
            </p>
          )}
        </aside>
      </main>

      <footer className="tv-footer tv-safe-x shrink-0 border-t border-white/10 text-center font-semibold text-white/40">
        SisbénÁgil · Pantalla de sala de espera ·{' '}
        {pantallaActiva
          ? 'Pantalla activa'
          : pantallaRespaldo
            ? 'Pantalla activa (respaldo)'
            : 'Actualización automática'}
      </footer>
    </div>
  );
}
