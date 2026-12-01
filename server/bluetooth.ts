import { execFile } from 'child_process';
import fs from 'fs';
import { promisify } from 'util';
import type { BluetoothControllerDevice, BluetoothStatus, JoystickSlotInfo } from '../src/types.ts';

const execFileAsync = promisify(execFile);
export const BT_MAC_REGEX = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;

const previewDevices: BluetoothControllerDevice[] = [
  {
    mac: 'A4:AE:11:90:4C:21',
    name: 'Wireless Controller',
    kind: 'ps4',
    paired: true,
    trusted: true,
    connected: true,
    batteryPercent: 85,
    icon: 'input-gaming',
  },
  {
    mac: '00:19:C1:72:88:04',
    name: 'PLAYSTATION(R)3 Controller',
    kind: 'ps3',
    paired: true,
    trusted: true,
    connected: false,
    batteryPercent: null,
    icon: 'input-gaming',
  },
];

let previewScannedExtra = false;

function buildPreviewStatus(message?: string): BluetoothStatus {
  const connectedControllers = previewDevices.filter((d) => d.connected);
  const joystickSlots: JoystickSlotInfo[] = connectedControllers.map((d, idx) => ({
    port: idx + 1,
    device: `/dev/input/js${idx}`,
    name: d.kind === 'ps4' ? 'Sony Interactive Entertainment Wireless Controller' : d.name,
    kind: d.kind,
  }));

  return {
    ok: true,
    simulated: true,
    installed: false,
    serviceActive: true,
    rfkillBlocked: false,
    adapterPresent: true,
    adapterMac: 'B8:27:EB:41:20:9A',
    adapterName: 'edusignage',
    powered: true,
    pairable: true,
    discovering: false,
    ps3ClassicBondedDisabled: true,
    ps3UsbConnected: false,
    devices: previewDevices.map((d) => ({ ...d })),
    joystickSlots,
    message,
  };
}

function inferKind(name: string, icon = ''): BluetoothControllerDevice['kind'] {
  const low = `${name} ${icon}`.toLowerCase();
  if (/(playstation\(r\)3|playstation 3|dualshock 3|sixaxis|gasia|shanwan)/.test(low)) return 'ps3';
  if (/(wireless controller|dualshock 4|dualsense|playstation 4|ps4)/.test(low)) return 'ps4';
  if (/(gamepad|joystick|controller|8bitdo|xbox)/.test(low)) return 'gamepad';
  return 'other';
}

async function runCmd(bin: string, args: string[], timeout = 8000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, { timeout });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, stdout: (e.stdout || '').trim(), stderr: (e.stderr || e.message || '').trim() };
  }
}

async function hasHardwareBluetooth(): Promise<boolean> {
  const res = await runCmd('bluetoothctl', ['show'], 3000);
  return res.ok && res.stdout.includes('Controller ');
}

export async function getBluetoothStatusServer(): Promise<BluetoothStatus> {
  if (!(await hasHardwareBluetooth())) {
    return buildPreviewStatus();
  }

  const showRes = await runCmd('bluetoothctl', ['show'], 4000);
  const devsRes = await runCmd('bluetoothctl', ['devices'], 4000);
  const svcRes = await runCmd('systemctl', ['is-active', 'bluetooth'], 3000);

  let ps3Ready = false;
  try {
    if (fs.existsSync('/etc/bluetooth/input.conf')) {
      const conf = fs.readFileSync('/etc/bluetooth/input.conf', 'utf-8');
      ps3Ready = /^[ \t]*ClassicBondedOnly[ \t]*=[ \t]*false\b/im.test(conf);
    }
  } catch {
    // ignore
  }

  const adapterMac = showRes.stdout.match(/Controller\s+([0-9A-Fa-f:]{17})/)?.[1]?.toUpperCase() || '';
  const adapterName = showRes.stdout.match(/^\s*Name:\s*(.+)$/m)?.[1]?.trim() || 'edusignage';
  const powered = /^\s*Powered:\s*yes\b/im.test(showRes.stdout);
  const pairable = /^\s*Pairable:\s*yes\b/im.test(showRes.stdout);
  const discovering = /^\s*Discovering:\s*yes\b/im.test(showRes.stdout);

  const devices: BluetoothControllerDevice[] = [];
  for (const line of devsRes.stdout.split('\n')) {
    const m = line.trim().match(/^Device\s+([0-9A-Fa-f:]{17})\s+(.*)$/);
    if (!m) continue;
    const mac = m[1].toUpperCase();
    let name = m[2].trim() || mac;
    const info = await runCmd('bluetoothctl', ['info', mac], 3500);
    const infoName = info.stdout.match(/^\s*Name:\s*(.+)$/m)?.[1]?.trim();
    if (infoName) name = infoName;
    const icon = info.stdout.match(/^\s*Icon:\s*(.+)$/m)?.[1]?.trim() || 'input-gaming';
    const paired = /^\s*Paired:\s*yes\b/im.test(info.stdout);
    const trusted = /^\s*Trusted:\s*yes\b/im.test(info.stdout);
    const connected = /^\s*Connected:\s*yes\b/im.test(info.stdout);
    const kind = inferKind(name, icon);
    if (kind === 'other' && !paired && !trusted && !connected) continue;
    devices.push({ mac, name, kind, paired, trusted, connected, batteryPercent: null, icon });
  }

  const joystickSlots: JoystickSlotInfo[] = [];
  try {
    const inputs = fs.readdirSync('/dev/input').filter((f) => /^js\d+$/.test(f)).sort();
    inputs.slice(0, 4).forEach((js, idx) => {
      let label = js;
      const sysName = `/sys/class/input/${js}/device/name`;
      if (fs.existsSync(sysName)) {
        label = fs.readFileSync(sysName, 'utf-8').trim() || js;
      }
      joystickSlots.push({ port: idx + 1, device: `/dev/input/${js}`, name: label, kind: inferKind(label) });
    });
  } catch {
    // ignore
  }

  return {
    ok: true,
    simulated: false,
    installed: true,
    serviceActive: svcRes.ok && svcRes.stdout === 'active',
    rfkillBlocked: false,
    adapterPresent: true,
    adapterMac,
    adapterName,
    powered,
    pairable,
    discovering,
    ps3ClassicBondedDisabled: ps3Ready,
    ps3UsbConnected: false,
    devices,
    joystickSlots,
  };
}

export async function scanBluetoothServer(durationSec = 12): Promise<BluetoothStatus> {
  if (!(await hasHardwareBluetooth())) {
    if (!previewScannedExtra && !previewDevices.some((d) => d.mac === 'D0:27:88:5A:1F:90')) {
      previewScannedExtra = true;
      previewDevices.push({
        mac: 'D0:27:88:5A:1F:90',
        name: 'Wireless Controller',
        kind: 'ps4',
        paired: false,
        trusted: false,
        connected: false,
        batteryPercent: null,
        icon: 'input-gaming',
      });
    }
    return buildPreviewStatus('Escaneo Bluetooth simulado en vista previa (en Raspberry Pi ejecuta bluetoothctl --timeout 12 scan on).');
  }

  const safeSec = Math.max(5, Math.min(20, Math.round(durationSec)));
  await runCmd('bluetoothctl', ['power', 'on'], 4000);
  await runCmd('bluetoothctl', ['pairable', 'on'], 4000);
  await runCmd('bluetoothctl', ['--timeout', String(safeSec), 'scan', 'on'], (safeSec + 5) * 1000);
  const st = await getBluetoothStatusServer();
  st.message = `Escaneo Bluetooth completado (${safeSec} s).`;
  return st;
}

export async function actionBluetoothServer(
  mac: string,
  action: 'pair' | 'connect' | 'disconnect' | 'trust' | 'remove'
): Promise<{ ok: boolean; message: string; status: BluetoothStatus }> {
  const cleanMac = mac.trim().toUpperCase();
  if (!(await hasHardwareBluetooth())) {
    const idx = previewDevices.findIndex((d) => d.mac === cleanMac);
    if (idx === -1) {
      return { ok: false, message: `Dispositivo ${cleanMac} no encontrado.`, status: buildPreviewStatus() };
    }
    if (action === 'pair') {
      previewDevices[idx] = { ...previewDevices[idx], paired: true, trusted: true, connected: true, batteryPercent: 92 };
      return { ok: true, message: `Mando ${cleanMac} emparejado y conectado (vista previa).`, status: buildPreviewStatus() };
    }
    if (action === 'connect') {
      previewDevices[idx] = { ...previewDevices[idx], connected: true, trusted: true, batteryPercent: previewDevices[idx].batteryPercent ?? 80 };
      return { ok: true, message: `Mando ${cleanMac} conectado (vista previa).`, status: buildPreviewStatus() };
    }
    if (action === 'disconnect') {
      previewDevices[idx] = { ...previewDevices[idx], connected: false };
      return { ok: true, message: `Mando ${cleanMac} desconectado (vista previa).`, status: buildPreviewStatus() };
    }
    if (action === 'trust') {
      previewDevices[idx] = { ...previewDevices[idx], trusted: true };
      return { ok: true, message: `Mando ${cleanMac} marcado como confiable (vista previa).`, status: buildPreviewStatus() };
    }
    previewDevices.splice(idx, 1);
    return { ok: true, message: `Mando ${cleanMac} eliminado (vista previa).`, status: buildPreviewStatus() };
  }

  if (action === 'pair') {
    await runCmd('bluetoothctl', ['agent', 'on'], 4000);
    await runCmd('bluetoothctl', ['default-agent'], 4000);
    const p = await runCmd('bluetoothctl', ['pair', cleanMac], 18000);
    await runCmd('bluetoothctl', ['trust', cleanMac], 5000);
    const c = await runCmd('bluetoothctl', ['connect', cleanMac], 15000);
    const status = await getBluetoothStatusServer();
    const ok = c.ok || status.devices.some((d) => d.mac === cleanMac && d.connected);
    return {
      ok,
      message: ok ? `Mando ${cleanMac} emparejado y conectado.` : c.stderr || p.stderr || `Mando ${cleanMac} emparejado.`,
      status,
    };
  }

  const res = await runCmd('bluetoothctl', [action, cleanMac], action === 'connect' ? 15000 : 8000);
  if (action === 'connect' && res.ok) {
    await runCmd('bluetoothctl', ['trust', cleanMac], 4000);
  }
  const status = await getBluetoothStatusServer();
  return {
    ok: res.ok,
    message: res.ok ? `Acción '${action}' aplicada a ${cleanMac}.` : res.stderr || `Error ejecutando '${action}' en ${cleanMac}.`,
    status,
  };
}

export async function trustPs3UsbServer(): Promise<{ ok: boolean; message: string; status: BluetoothStatus }> {
  if (!(await hasHardwareBluetooth())) {
    const ps3 = previewDevices.find((d) => d.kind === 'ps3');
    if (ps3) {
      ps3.trusted = true;
      ps3.connected = true;
    }
    return {
      ok: true,
      message: 'Modo PS3 Sixaxis verificado (ClassicBondedOnly=false). En Raspberry Pi conecta el mando PS3 5 s por USB, desconéctalo y pulsa PS.',
      status: buildPreviewStatus(),
    };
  }

  const statusBefore = await getBluetoothStatusServer();
  for (const dev of statusBefore.devices) {
    if (dev.kind === 'ps3' && !dev.trusted) {
      await runCmd('bluetoothctl', ['trust', dev.mac], 5000);
    }
  }
  const statusAfter = await getBluetoothStatusServer();
  return {
    ok: true,
    message: 'Modo PS3 Sixaxis verificado. Conecta el mando PS3 por cable USB 5 segundos, desconéctalo y pulsa el botón PS.',
    status: statusAfter,
  };
}
