'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type WakeLockSentinelLike = {
  released: boolean;
  release: () => Promise<void>;
  addEventListener: (type: 'release', listener: () => void) => void;
  removeEventListener: (type: 'release', listener: () => void) => void;
};

type WakeLockNavigator = Navigator & {
  wakeLock?: {
    request: (type: 'screen') => Promise<WakeLockSentinelLike>;
  };
};

type VideoRef = {
  current: HTMLVideoElement | null;
};

export interface KeepAwakeState {
  /** El navegador expone la API Screen Wake Lock. */
  soportado: boolean;
  /** La pantalla está bloqueada contra suspensión mediante la API. */
  activo: boolean;
  /** Se está usando el video de respaldo porque la API no está disponible. */
  respaldo: boolean;
  /** Último error al intentar activar la protección. */
  error: string | null;
  /** Reintenta activar la protección (útil tras una interacción o al volver a la pestaña). */
  solicitar: () => Promise<void>;
}

/**
 * Evita que la TV entre en suspensión o apague la pantalla mientras la vista
 * permanezca abierta.
 *
 * 1. Usa la API estándar Screen Wake Lock cuando el navegador la soporta.
 * 2. Si no está disponible (TVs antiguas o HTTP sin contexto seguro), reproduce
 *    un video minúsculo en bucle como respaldo, igual que hacen las librerías
 *    tipo NoSleep.js.
 *
 * La API puede liberar el bloqueo cuando la pestaña pasa a segundo plano, por
 * eso se vuelve a solicitar al recuperar visibilidad, al entrar/salir de
 * pantalla completa y ante cualquier interacción del control remoto.
 */
export function useKeepAwake(videoRef: VideoRef): KeepAwakeState {
  const [soportado, setSoportado] = useState(false);
  const [activo, setActivo] = useState(false);
  const [respaldo, setRespaldo] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lockRef = useRef<WakeLockSentinelLike | null>(null);
  const solicitandoRef = useRef(false);
  const montadoRef = useRef(true);

  const detenerRespaldo = useCallback(() => {
    const video = videoRef.current;
    if (video) {
      try {
        video.pause();
      } catch {
        // el navegador puede no permitir pausar un video aún no cargado
      }
    }
    if (montadoRef.current) {
      setRespaldo(false);
    }
  }, [videoRef]);

  const reproducirRespaldo = useCallback(async () => {
    const video = videoRef.current;
    if (!video) {
      return;
    }

    try {
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      const reproduccion = video.play();
      if (reproduccion !== undefined) {
        await reproduccion;
      }
      if (video.paused) {
        throw new Error('El video de respaldo no pudo iniciarse');
      }
      if (montadoRef.current) {
        setRespaldo(true);
        setError(null);
      }
    } catch {
      if (montadoRef.current) {
        setRespaldo(false);
        setError('Presione OK para activar la protección de pantalla.');
      }
    }
  }, [videoRef]);

  const solicitar = useCallback(async () => {
    if (
      !montadoRef.current ||
      typeof document === 'undefined' ||
      document.visibilityState !== 'visible' ||
      solicitandoRef.current ||
      (lockRef.current !== null && !lockRef.current.released)
    ) {
      return;
    }

    solicitandoRef.current = true;
    try {
      const nav = navigator as WakeLockNavigator;
      if (!nav.wakeLock) {
        setSoportado(false);
        setActivo(false);
        await reproducirRespaldo();
        return;
      }

      setSoportado(true);
      const lock = await nav.wakeLock.request('screen');
      if (!montadoRef.current) {
        void lock.release().catch(() => undefined);
        return;
      }

      lockRef.current = lock;
      setActivo(true);
      setRespaldo(false);
      setError(null);
      detenerRespaldo();

      lock.addEventListener('release', () => {
        if (lockRef.current === lock) {
          lockRef.current = null;
          if (montadoRef.current) {
            setActivo(false);
          }
        }
      });
    } catch (e) {
      if (!montadoRef.current) {
        return;
      }

      setActivo(false);
      const nombre = e instanceof DOMException ? e.name : '';
      if (nombre === 'NotAllowedError' || nombre === 'SecurityError') {
        setError('El navegador bloqueó la protección. Presione OK para reintentar.');
      } else if (nombre === 'NotSupportedError') {
        setError('Este navegador no soporta mantener la pantalla activa.');
      } else {
        setError('No se pudo activar la protección de pantalla.');
      }
      await reproducirRespaldo();
    } finally {
      solicitandoRef.current = false;
    }
  }, [detenerRespaldo, reproducirRespaldo]);

  useEffect(() => {
    montadoRef.current = true;
    void solicitar();

    const alCambiarVisibilidad = () => {
      if (document.visibilityState === 'visible') {
        void solicitar();
      } else {
        detenerRespaldo();
      }
    };

    const alInteractuar = () => {
      if (document.visibilityState === 'visible' && !lockRef.current) {
        void solicitar();
      }
    };

    document.addEventListener('visibilitychange', alCambiarVisibilidad);
    document.addEventListener('fullscreenchange', alCambiarVisibilidad);
    window.addEventListener('pointerdown', alInteractuar);
    window.addEventListener('keydown', alInteractuar);

    return () => {
      montadoRef.current = false;
      document.removeEventListener('visibilitychange', alCambiarVisibilidad);
      document.removeEventListener('fullscreenchange', alCambiarVisibilidad);
      window.removeEventListener('pointerdown', alInteractuar);
      window.removeEventListener('keydown', alInteractuar);
      detenerRespaldo();

      const lock = lockRef.current;
      lockRef.current = null;
      if (lock && !lock.released) {
        void lock.release().catch(() => undefined);
      }
    };
  }, [detenerRespaldo, solicitar]);

  // Latido de seguridad: si el navegador libera el bloqueo o pausa el video
  // de respaldo, se vuelve a activar sin esperar a que el operador interactúe.
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState !== 'visible') {
        return;
      }
      if (lockRef.current && !lockRef.current.released) {
        return;
      }
      void solicitar();
    }, 30000);

    return () => clearInterval(id);
  }, [solicitar]);

  return { soportado, activo, respaldo, error, solicitar };
}
