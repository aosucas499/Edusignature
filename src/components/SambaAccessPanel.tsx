import { Check, Copy, FolderKey, KeyRound, RefreshCw } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import type { SambaStatus } from '../types';
import { apiRequest } from '../utils/api';

interface SambaAccessPanelProps {
  mdnsAddress: string;
  localIp: string;
  onNotify: (msg: string, isError?: boolean) => void;
  onRefreshState: () => void;
}

export const SambaAccessPanel: React.FC<SambaAccessPanelProps> = ({
  mdnsAddress,
  localIp,
  onNotify,
  onRefreshState,
}) => {
  const [status, setStatus] = useState<SambaStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [target, setTarget] = useState('both');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [syncLinuxPassword, setSyncLinuxPassword] = useState(true);
  const [saving, setSaving] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await apiRequest<SambaStatus>('/api/system/samba');
      setStatus(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'No se pudo consultar el estado de Samba.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedPath(text);
      window.setTimeout(() => setCopiedPath((prev) => (prev === text ? null : prev)), 2000);
      onNotify(`Ruta copiada: ${text}`);
    } catch {
      onNotify(`Ruta Samba: ${text}`);
    }
  };

  const handleAction = async (action: 'start' | 'stop' | 'restart' | 'configure') => {
    setActionBusy(action);
    setErrorMsg(null);
    try {
      const res = await apiRequest<SambaStatus>('/api/system/samba/action', {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      setStatus(res);
      onNotify(res.message || 'Operación Samba completada.');
      onRefreshState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error ejecutando operación Samba.';
      setErrorMsg(msg);
      onNotify(msg, true);
    } finally {
      setActionBusy(null);
    }
  };

  const handleSyncCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    if (password.length < 4) {
      const msg = 'La contraseña debe tener al menos 4 caracteres.';
      setErrorMsg(msg);
      onNotify(msg, true);
      return;
    }
    if (password !== confirmPassword) {
      const msg = 'Las contraseñas introducidas no coinciden.';
      setErrorMsg(msg);
      onNotify(msg, true);
      return;
    }

    setSaving(true);
    try {
      const res = await apiRequest<SambaStatus>('/api/system/samba/sync-credentials', {
        method: 'POST',
        body: JSON.stringify({
          target,
          password,
          confirmPassword,
          syncLinuxPassword,
        }),
      });
      setStatus(res);
      setPassword('');
      setConfirmPassword('');
      onNotify(res.message || 'Credenciales Samba aplicadas.');
      onRefreshState();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error aplicando credenciales Samba.';
      setErrorMsg(msg);
      onNotify(msg, true);
    } finally {
      setSaving(false);
    }
  };

  const sshUser = status?.primarySshUser || null;
  const hostHint = mdnsAddress || localIp || 'edusignage.local';

  return (
    <section
      id="samba-access-panel"
      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-5 text-xs"
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <FolderKey className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">
              Acceso Samba en Red Local y Sincronización SSH
            </h3>
            <p className="text-slate-500 dark:text-slate-400">
              Samba usa su propia base de claves independiente de Linux. Sincroniza aquí tu usuario SSH y{' '}
              <span className="font-mono">edusignage</span> para acceder sin errores a multimedia y copias de seguridad.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading || actionBusy !== null}
            onClick={loadStatus}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </button>

          <button
            type="button"
            disabled={actionBusy !== null}
            onClick={() => handleAction(status?.serviceActive ? 'stop' : 'start')}
            className={`px-3 py-1.5 rounded-lg font-medium whitespace-nowrap shrink-0 ${
              status?.serviceActive
                ? 'border border-amber-300 dark:border-amber-800 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/30'
                : 'bg-emerald-600 hover:bg-emerald-700 text-white'
            }`}
          >
            {actionBusy === 'start' || actionBusy === 'stop'
              ? 'Aplicando…'
              : status?.serviceActive
              ? 'Detener Samba'
              : 'Iniciar Samba'}
          </button>

          <button
            type="button"
            disabled={actionBusy !== null}
            onClick={() => handleAction('configure')}
            className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 font-medium whitespace-nowrap shrink-0"
          >
            {actionBusy === 'configure' ? 'Reaplicando…' : 'Reparar recursos'}
          </button>
        </div>
      </div>

      {/* Línea compacta de estado */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-slate-600 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800 pt-3">
        <span>
          Servicio smbd:{' '}
          <strong className={status?.serviceActive ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}>
            {status?.serviceActive ? 'Activo' : 'Detenido'}
          </strong>
        </span>
        <span aria-hidden="true">·</span>
        <span>
          Usuario SSH principal:{' '}
          <strong className="font-mono text-slate-900 dark:text-slate-100">{sshUser || 'Pendiente detectar en Pi'}</strong>
        </span>
        <span aria-hidden="true">·</span>
        <span>
          Host de red:{' '}
          <span className="font-mono text-slate-900 dark:text-slate-100">{hostHint}</span>
          {localIp && localIp !== '127.0.0.1' ? ` / ${localIp}` : ''}
        </span>
        {status?.simulated && (
          <>
            <span aria-hidden="true">·</span>
            <span>Vista previa local (en Raspberry Pi ejecuta smbpasswd y chpasswd reales)</span>
          </>
        )}
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-300 dark:border-red-900 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      )}

      {/* Grid de dos columnas: Recursos + Usuarios a la izquierda, Sincronización de clave a la derecha */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 pt-2 border-t border-slate-100 dark:border-slate-800">
        <div className="xl:col-span-7 space-y-5">
          {/* Tabla de recursos compartidos */}
          <div className="space-y-2">
            <h4 className="font-semibold text-slate-900 dark:text-slate-100">
              Carpetas Compartidas Configuradas
            </h4>
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 pr-3 font-medium">Recurso</th>
                    <th className="py-2 pr-3 font-medium">Ruta Windows / macOS</th>
                    <th className="py-2 pr-3 font-medium">Usuarios válidos</th>
                    <th className="py-2 text-right font-medium">Copiar</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {(status?.shares || []).map((sh) => {
                    const unc = `\\\\${hostHint}\\${sh.name}`;
                    const smbUrl = `smb://${hostHint}/${sh.name}`;
                    return (
                      <tr key={sh.name}>
                        <td className="py-2.5 pr-3">
                          <div className="font-mono font-medium text-slate-900 dark:text-slate-100">{sh.name}</div>
                          <div className="font-mono text-[11px] text-slate-500">{sh.path}</div>
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                          <div>{unc}</div>
                          <div className="text-slate-500">{smbUrl}</div>
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                          {sh.validUsers.length > 0 ? sh.validUsers.join(', ') : 'edusignage'}
                        </td>
                        <td className="py-2.5 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleCopy(unc)}
                            className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center gap-1 whitespace-nowrap"
                          >
                            {copiedPath === unc ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                            <span>{copiedPath === unc ? 'Copiada' : 'Windows'}</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Tabla de usuarios detectados */}
          <div className="space-y-2 pt-3 border-t border-slate-100 dark:border-slate-800">
            <h4 className="font-semibold text-slate-900 dark:text-slate-100">
              Usuarios del Sistema Autorizados en Samba
            </h4>
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 pr-3 font-medium">Usuario</th>
                    <th className="py-2 pr-3 font-medium">Tipo</th>
                    <th className="py-2 pr-3 font-medium">UID</th>
                    <th className="py-2 font-medium">Estado en Samba</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70 tabular-nums">
                  {(status?.users || []).map((u) => (
                    <tr key={u.username}>
                      <td className="py-2 pr-3 font-mono font-medium text-slate-900 dark:text-slate-100">
                        {u.username}
                      </td>
                      <td className="py-2 pr-3 text-slate-600 dark:text-slate-400">
                        {u.kind === 'ssh' ? 'Usuario SSH' : 'Servicio local'}
                      </td>
                      <td className="py-2 pr-3 font-mono text-slate-500">{u.uid}</td>
                      <td className="py-2">
                        {u.hasSambaPassword && u.sambaEnabled ? (
                          <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                            Habilitado para acceso Samba
                          </span>
                        ) : (
                          <span className="text-amber-700 dark:text-amber-400 font-medium">
                            Falta fijar contraseña Samba
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Formulario de sincronización Samba / SSH */}
        <form
          onSubmit={handleSyncCredentials}
          className="xl:col-span-5 xl:border-l xl:border-slate-100 dark:xl:border-slate-800 xl:pl-6 space-y-4"
        >
          <div>
            <h4 className="font-semibold text-slate-900 dark:text-slate-100">
              Sincronizar Contraseña Samba y SSH
            </h4>
            <p className="text-slate-500 dark:text-slate-400 mt-0.5">
              Establece tu clave habitual para entrar a <span className="font-mono">EduSignage-Media</span> y{' '}
              <span className="font-mono">EduSignage-Backups</span>.
            </p>
          </div>

          <div>
            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
              Usuario destino
            </label>
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              <option value="both">
                Ambos: {sshUser ? `${sshUser} (SSH)` : 'usuario SSH'} y edusignage (misma clave)
              </option>
              {status?.users
                .filter((u) => u.kind === 'ssh')
                .map((u) => (
                  <option key={u.username} value={u.username}>
                    Solo {u.username} (usuario SSH del sistema)
                  </option>
                ))}
              <option value="edusignage">Solo edusignage (usuario de servicio)</option>
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                Contraseña Samba
              </label>
              <input
                type="password"
                required
                minLength={4}
                maxLength={128}
                autoComplete="new-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Mín. 4 caracteres"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                Repetir contraseña
              </label>
              <input
                type="password"
                required
                minLength={4}
                maxLength={128}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirmar clave"
                className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          </div>

          <label className="flex items-start gap-2.5 text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={syncLinuxPassword}
              onChange={(e) => setSyncLinuxPassword(e.target.checked)}
              className="mt-0.5"
            />
            <span>
              Sincronizar también la contraseña Linux/SSH para que usuario y clave sean exactamente idénticos en SSH y Samba.
            </span>
          </label>

          <div className="pt-1 flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{saving ? 'Aplicando credenciales…' : 'Aplicar credenciales Samba'}</span>
            </button>
          </div>
        </form>
      </div>
    </section>
  );
};
