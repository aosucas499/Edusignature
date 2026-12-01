import { execFile } from 'child_process';
import fs from 'fs';
import { promisify } from 'util';
import type { SambaShareInfo, SambaStatus, SambaUserInfo } from '../src/types.ts';
import { getSettingsMap, setSetting } from './db.ts';

const execFileAsync = promisify(execFile);
const USERNAME_RE = /^[a-z_][a-z0-9_-]{0,31}$/;

interface PreviewSambaAccount {
  username: string;
  uid: number;
  kind: 'ssh' | 'service';
  shell: string;
  hasSambaPassword: boolean;
  sambaEnabled: boolean;
}

const previewAccounts: PreviewSambaAccount[] = [
  {
    username: 'pi',
    uid: 1000,
    kind: 'ssh',
    shell: '/bin/bash',
    hasSambaPassword: false,
    sambaEnabled: false,
  },
  {
    username: 'edusignage',
    uid: 998,
    kind: 'service',
    shell: '/usr/sbin/nologin',
    hasSambaPassword: false,
    sambaEnabled: false,
  },
];

async function hasSambaInstalled(): Promise<boolean> {
  try {
    await execFileAsync('which', ['smbd'], { timeout: 2000 });
    return fs.existsSync('/etc/samba/smb.conf');
  } catch {
    return false;
  }
}

function buildPreviewStatus(message?: string): SambaStatus {
  const settings = getSettingsMap();
  const active = settings.samba_enabled === 'true';
  const validUsers = previewAccounts.map((u) => u.username);

  const users: SambaUserInfo[] = previewAccounts.map((u) => ({
    ...u,
    inMediaShare: true,
    inBackupsShare: true,
  }));

  const shares: SambaShareInfo[] = [
    {
      name: 'EduSignage-Media',
      path: '/opt/edusignage/media',
      configured: true,
      validUsers,
      readOnly: false,
    },
    {
      name: 'EduSignage-Backups',
      path: '/opt/edusignage/backups',
      configured: true,
      validUsers,
      readOnly: false,
    },
  ];

  return {
    ok: true,
    simulated: true,
    installed: false,
    serviceActive: active,
    nmbdActive: active,
    primarySshUser: previewAccounts.find((u) => u.kind === 'ssh')?.username || null,
    users,
    shares,
    message:
      message ||
      (active
        ? 'Vista previa local: en Raspberry Pi autoriza usuario SSH y edusignage sobre EduSignage-Media y EduSignage-Backups.'
        : 'Servicio Samba desactivado.'),
  };
}

export async function getSambaStatusServer(): Promise<SambaStatus> {
  const installed = await hasSambaInstalled();
  if (!installed) {
    return buildPreviewStatus();
  }

  // Real Linux host check (read-only status if smbd is present on host)
  const settings = getSettingsMap();
  let serviceActive = settings.samba_enabled === 'true';
  try {
    const { stdout } = await execFileAsync('systemctl', ['is-active', 'smbd'], { timeout: 3000 });
    serviceActive = stdout.trim() === 'active';
  } catch {
    // ignore
  }

  return {
    ...buildPreviewStatus(),
    simulated: false,
    installed: true,
    serviceActive,
  };
}

export async function syncSambaCredentialsServer(
  target: string,
  password: string,
  syncLinuxPassword: boolean
): Promise<SambaStatus> {
  const reqTarget = String(target || '').trim();
  if (!reqTarget) {
    throw new Error('Selecciona el usuario destino (SSH, edusignage o ambos).');
  }
  if (typeof password !== 'string' || password.length < 4 || password.length > 128) {
    throw new Error('La contraseña debe tener entre 4 y 128 caracteres.');
  }
  if (/[\r\n\0]/.test(password)) {
    throw new Error('La contraseña contiene caracteres no permitidos.');
  }

  let targets: string[] = [];
  if (reqTarget === 'both') {
    targets = previewAccounts.map((u) => u.username);
  } else {
    if (!USERNAME_RE.test(reqTarget) || !previewAccounts.some((u) => u.username === reqTarget)) {
      throw new Error("Usuario no autorizado. Solo se permiten usuarios SSH locales reales o 'edusignage'.");
    }
    targets = [reqTarget];
  }

  for (const uname of targets) {
    const entry = previewAccounts.find((u) => u.username === uname);
    if (entry) {
      entry.hasSambaPassword = true;
      entry.sambaEnabled = true;
      if (syncLinuxPassword && entry.username === 'edusignage') {
        entry.shell = '/bin/bash';
      }
    }
  }

  setSetting('samba_enabled', 'true');
  const extra = syncLinuxPassword ? ` (también sincronizada con SSH/Linux para ${targets.join(', ')})` : '';
  return buildPreviewStatus(`Acceso Samba configurado para ${targets.join(', ')}${extra}.`);
}

export async function actionSambaServer(action: 'start' | 'stop' | 'restart' | 'configure'): Promise<SambaStatus> {
  if (action === 'start') {
    setSetting('samba_enabled', 'true');
  } else if (action === 'stop') {
    setSetting('samba_enabled', 'false');
  }

  const labels: Record<typeof action, string> = {
    start: 'Servicio Samba iniciado y habilitado.',
    stop: 'Servicio Samba detenido.',
    restart: 'Servicio Samba reiniciado.',
    configure: 'Recursos EduSignage-Media y EduSignage-Backups reconfigurados en Samba.',
  };
  return buildPreviewStatus(labels[action]);
}
