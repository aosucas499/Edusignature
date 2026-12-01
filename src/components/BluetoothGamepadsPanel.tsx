import { Bluetooth, Gamepad2, RefreshCw, Search, Trash2, Usb } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import type { BluetoothControllerDevice, BluetoothStatus } from '../types';
import { apiRequest } from '../utils/api';

interface BluetoothGamepadsPanelProps {
  onNotify: (msg: string, isError?: boolean) => void;
  onRefreshState: () => void;
}

const KIND_LABELS: Record<BluetoothControllerDevice['kind'], string> = {
  ps4: 'PS4 DualShock 4',
  ps3: 'PS3 DualShock 3',
  gamepad: 'Mando Bluetooth',
  other: 'Dispositivo',
};

export const BluetoothGamepadsPanel: React.FC<BluetoothGamepadsPanelProps> = ({
  onNotify,
  onRefreshState,
}) => {
  const [status, setStatus] = useState<BluetoothStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [scanning, setScanning] = useState(false);
  const [ps3Checking, setPs3Checking] = useState(false);
  const [busyMac, setBusyMac] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await apiRequest<BluetoothStatus>('/api/system/bluetooth');
      setStatus(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo consultar el estado Bluetooth.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleScan = async () => {
    setScanning(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<BluetoothStatus>('/api/system/bluetooth/scan', {
        method: 'POST',
        body: JSON.stringify({ duration: 12 }),
      });
      setStatus(res);
      const msg = res.message || 'Escaneo Bluetooth completado.';
      setFeedbackMsg(msg);
      onNotify(msg, !res.ok);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error escaneando dispositivos Bluetooth.';
      setErrorMsg(msg);
      onNotify(msg, true);
    } finally {
      setScanning(false);
    }
  };

  const handlePs3Usb = async () => {
    setPs3Checking(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string; status: BluetoothStatus }>(
        '/api/system/bluetooth/ps3-usb',
        { method: 'POST' }
      );
      if (res.status) setStatus(res.status);
      setFeedbackMsg(res.message);
      onNotify(res.message, !res.ok);
      onRefreshState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error verificando mando PS3 por USB.';
      setErrorMsg(msg);
      onNotify(msg, true);
    } finally {
      setPs3Checking(false);
    }
  };

  const handleDeviceAction = async (
    mac: string,
    action: 'pair' | 'connect' | 'disconnect' | 'trust' | 'remove'
  ) => {
    setBusyMac(mac);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ ok: boolean; message: string; status: BluetoothStatus }>(
        '/api/system/bluetooth/action',
        {
          method: 'POST',
          body: JSON.stringify({ mac, action }),
        }
      );
      if (res.status) setStatus(res.status);
      setFeedbackMsg(res.message);
      onNotify(res.message, !res.ok);
      onRefreshState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Error ejecutando '${action}' en ${mac}.`;
      setErrorMsg(msg);
      onNotify(msg, true);
    } finally {
      setBusyMac(null);
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4 text-xs">
      {/* Encabezado y acciones principales */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
        <div className="space-y-1">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Bluetooth className="w-4 h-4 text-blue-600 shrink-0" />
            <span>Mandos Bluetooth PS3 y PS4 para RetroArch</span>
          </h3>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-slate-500 dark:text-slate-400">
            <span>
              Servicio BlueZ: {status?.serviceActive ? 'Activo' : 'Inactivo'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              Adaptador: {status?.adapterMac || 'Sin detectar'}
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Modo PS3 Sixaxis: {status?.ps3ClassicBondedDisabled ? 'Listo (ClassicBondedOnly=false)' : 'Pendiente RPi'}
            </span>
            {status?.simulated && (
              <>
                <span aria-hidden="true">·</span>
                <span>Vista previa simulada</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading || scanning || ps3Checking}
            onClick={() => void loadStatus()}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </button>
          <button
            type="button"
            disabled={loading || scanning || ps3Checking}
            onClick={() => void handlePs3Usb()}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Usb className="w-3.5 h-3.5" />
            <span>{ps3Checking ? 'Verificando PS3...' : 'Comprobar PS3 USB'}</span>
          </button>
          <button
            type="button"
            disabled={loading || scanning || ps3Checking}
            onClick={() => void handleScan()}
            className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Search className="w-3.5 h-3.5" />
            <span>{scanning ? 'Escaneando (12 s)...' : 'Escanear mandos (12 s)'}</span>
          </button>
        </div>
      </div>

      {/* Guía rápida de emparejamiento sin tarjetas anidadas */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 py-2 border-b border-slate-100 dark:border-slate-800/80 text-slate-600 dark:text-slate-300">
        <div className="space-y-1">
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            01. PS4 (DualShock 4) por Bluetooth
          </div>
          <p className="leading-relaxed">
            Mantén pulsados <span className="font-mono text-slate-900 dark:text-slate-100">Share + PS</span> durante 3 segundos hasta que la luz blanca parpadee rápido y pulsa <strong>Escanear mandos</strong>.
          </p>
        </div>
        <div className="space-y-1">
          <div className="font-semibold text-slate-900 dark:text-slate-100">
            02. PS3 (DualShock 3) por cable USB + Bluetooth
          </div>
          <p className="leading-relaxed">
            Conecta el mando PS3 por USB a la Raspberry Pi 5 segundos, desconecta el cable y pulsa el botón <span className="font-mono text-slate-900 dark:text-slate-100">PS</span>. Usa <strong>Comprobar PS3 USB</strong> para autorizarlo automáticamente.
          </p>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => void loadStatus()}
            className="underline font-medium whitespace-nowrap shrink-0"
          >
            Reintentar
          </button>
        </div>
      )}

      {feedbackMsg && !errorMsg && (
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-slate-700 dark:text-slate-300 font-mono text-[11px]">
          {feedbackMsg}
        </div>
      )}

      {/* Tabla de mandos Bluetooth */}
      {loading && !status ? (
        <div className="py-6 text-center text-slate-500 dark:text-slate-400">
          Consultando adaptador y mandos Bluetooth...
        </div>
      ) : status && status.devices.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <th className="py-2 pr-3 font-medium">Mando</th>
                <th className="py-2 pr-3 font-medium">MAC Bluetooth</th>
                <th className="py-2 pr-3 font-medium">Estado</th>
                <th className="py-2 pr-3 font-medium text-right">Batería</th>
                <th className="py-2 text-right font-medium">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {status.devices.map((dev) => {
                const isBusy = busyMac === dev.mac || scanning;
                return (
                  <tr key={dev.mac} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors">
                    <td className="py-2.5 pr-3">
                      <div className="font-medium text-slate-900 dark:text-slate-100">{dev.name}</div>
                      <div className="text-slate-500 dark:text-slate-400">{KIND_LABELS[dev.kind]}</div>
                    </td>
                    <td className="py-2.5 pr-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {dev.mac}
                    </td>
                    <td className="py-2.5 pr-3">
                      <span
                        className={
                          dev.connected
                            ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                            : dev.paired
                            ? 'text-slate-700 dark:text-slate-200 font-medium'
                            : 'text-amber-600 dark:text-amber-400 font-medium'
                        }
                      >
                        {dev.connected ? 'Conectado' : dev.paired ? 'Emparejado (en espera)' : 'Detectado sin emparejar'}
                      </span>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {dev.trusted ? 'Confianza automática activa' : 'Sin confianza automática'}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200">
                      {typeof dev.batteryPercent === 'number' ? `${dev.batteryPercent}%` : '—'}
                    </td>
                    <td className="py-2.5 text-right whitespace-nowrap space-x-1.5">
                      {!dev.paired ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeviceAction(dev.mac, 'pair')}
                          className="px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium whitespace-nowrap shrink-0"
                        >
                          {busyMac === dev.mac ? 'Emparejando...' : 'Emparejar y conectar'}
                        </button>
                      ) : dev.connected ? (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeviceAction(dev.mac, 'disconnect')}
                          className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
                        >
                          Desconectar
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeviceAction(dev.mac, 'connect')}
                          className="px-2.5 py-1 rounded-md border border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 disabled:opacity-50 font-medium whitespace-nowrap shrink-0"
                        >
                          Conectar
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDeviceAction(dev.mac, 'remove')}
                        title="Olvidar dispositivo Bluetooth"
                        className="px-2 py-1 rounded-md border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 disabled:opacity-50 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Olvidar</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="py-5 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-lg space-y-2">
          <p className="text-slate-600 dark:text-slate-400">
            No hay mandos Bluetooth registrados todavía. Pon tu mando en modo emparejamiento y ejecuta un escaneo.
          </p>
          <button
            type="button"
            disabled={scanning}
            onClick={() => void handleScan()}
            className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium whitespace-nowrap shrink-0"
          >
            Escanear mandos ahora
          </button>
        </div>
      )}

      {/* Ranuras activas en RetroArch + atajos */}
      <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-slate-600 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-2">
          <Gamepad2 className="w-4 h-4 text-blue-600 shrink-0" />
          <span className="font-medium text-slate-800 dark:text-slate-200">
            Entradas activas en RetroArch:
          </span>
          {status && status.joystickSlots.length > 0 ? (
            status.joystickSlots.map((slot, idx) => (
              <span key={slot.device} className="font-mono tabular-nums">
                {idx > 0 ? '· ' : ''}Jugador {slot.port} ({slot.device}: {slot.name})
              </span>
            ))
          ) : (
            <span>Ningún joystick conectado actualmente en /dev/input/js*</span>
          )}
        </div>
        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
          Atajos RetroArch: Select+Start (Salir) · L3+R3 o Select+PS (Menú) · Vibración ON
        </div>
      </div>
    </section>
  );
};
