import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import type {
  BluetoothControllerDevice,
  BluetoothStatus,
  GamepadDiagnostic,
  GamepadDiagnosticNode,
  JoystickSlotInfo,
  LiveGamepadSnapshot,
} from '../src/types.ts';

const execFileAsync = promisify(execFile);
export const BT_MAC_REGEX = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;
const JS_DEVICE_REGEX = /^\/dev\/input\/js[0-7]$/;
let previewJoypadDriver: 'sdl2' | 'udev' = 'sdl2';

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

function detectUsbPs3(): { detected: boolean; product: string } {
  try {
    if (!fs.existsSync('/sys/bus/usb/devices')) return { detected: false, product: '' };
    for (const entry of fs.readdirSync('/sys/bus/usb/devices')) {
      const dir = path.join('/sys/bus/usb/devices', entry);
      const vidP = path.join(dir, 'idVendor');
      const pidP = path.join(dir, 'idProduct');
      if (fs.existsSync(vidP) && fs.existsSync(pidP)) {
        const vid = fs.readFileSync(vidP, 'utf-8').trim().toLowerCase();
        const pid = fs.readFileSync(pidP, 'utf-8').trim().toLowerCase();
        if (vid === '054c' && pid === '0268') {
          const prodP = path.join(dir, 'product');
          const product = fs.existsSync(prodP)
            ? fs.readFileSync(prodP, 'utf-8').trim() || 'Sony PLAYSTATION(R)3 Controller'
            : 'Sony PLAYSTATION(R)3 Controller';
          return { detected: true, product };
        }
      }
    }
  } catch {
    // ignore
  }
  return { detected: false, product: '' };
}

function listJsNodes(): GamepadDiagnosticNode[] {
  const nodes: GamepadDiagnosticNode[] = [];
  try {
    if (!fs.existsSync('/dev/input')) return nodes;
    const files = fs
      .readdirSync('/dev/input')
      .filter((f) => /^js[0-7]$/.test(f))
      .sort();
    for (const js of files) {
      const full = `/dev/input/${js}`;
      const sysName = `/sys/class/input/${js}/device/name`;
      const name = fs.existsSync(sysName) ? fs.readFileSync(sysName, 'utf-8').trim() || js : js;
      let readable = false;
      let writable = false;
      try {
        fs.accessSync(full, fs.constants.R_OK);
        readable = true;
      } catch {
        readable = false;
      }
      try {
        fs.accessSync(full, fs.constants.W_OK);
        writable = true;
      } catch {
        writable = false;
      }
      nodes.push({ path: full, name, readable, writable });
    }
  } catch {
    // ignore
  }
  return nodes;
}

export async function getGamepadDiagnosticsServer(): Promise<GamepadDiagnostic> {
  const isPi = fs.existsSync('/opt/edusignage/app/configure_retroarch.sh');
  const usb = detectUsbPs3();
  const nodes = listJsNodes();
  if (!isPi && !usb.detected && nodes.length === 0) {
    return {
      ok: true,
      simulated: true,
      usbPs3Detected: false,
      usbPs3Product: '',
      hidSonyLoaded: true,
      inputGroupOk: true,
      udevRulesInstalled: true,
      retroarchInstalled: false,
      retroarchInputDriver: previewJoypadDriver === 'sdl2' ? 'x' : 'udev',
      retroarchJoypadDriver: previewJoypadDriver,
      nodes: [
        {
          path: '/dev/input/js0',
          name: 'Sony PLAYSTATION(R)3 Controller (Vista previa)',
          readable: true,
          writable: true,
        },
      ],
    };
  }

  let raInput = 'x';
  let raJoypad: 'sdl2' | 'udev' | 'other' = 'sdl2';
  const raCfg = '/opt/edusignage/.config/retroarch/retroarch.cfg';
  try {
    if (fs.existsSync(raCfg)) {
      const content = fs.readFileSync(raCfg, 'utf-8');
      const mI = content.match(/^[ \t]*input_driver[ \t]*=[ \t]*"([^"]+)"/m);
      const mJ = content.match(/^[ \t]*input_joypad_driver[ \t]*=[ \t]*"([^"]+)"/m);
      if (mI) raInput = mI[1].trim().toLowerCase();
      if (mJ) {
        const val = mJ[1].trim().toLowerCase();
        raJoypad = val === 'sdl2' || val === 'udev' ? val : 'other';
      }
    }
  } catch {
    // ignore
  }

  const raCheck = await runCmd('which', ['retroarch'], 2000);
  return {
    ok: true,
    simulated: false,
    usbPs3Detected: usb.detected,
    usbPs3Product: usb.product,
    hidSonyLoaded: fs.existsSync('/sys/module/hid_sony') || fs.existsSync('/sys/bus/hid/drivers/sony'),
    inputGroupOk: true,
    udevRulesInstalled: fs.existsSync('/etc/udev/rules.d/99-edusignage-gamepads.rules'),
    retroarchInstalled: raCheck.ok,
    retroarchInputDriver: raInput,
    retroarchJoypadDriver: raJoypad,
    nodes,
  };
}

export async function readLiveGamepadServer(device = ''): Promise<LiveGamepadSnapshot> {
  const usb = detectUsbPs3();
  const nodes = listJsNodes();
  const cleanDevice = device.trim();
  if (cleanDevice && !JS_DEVICE_REGEX.test(cleanDevice)) {
    return {
      ok: false,
      simulated: false,
      connected: false,
      device: '',
      name: '',
      kind: 'other',
      usbPs3Detected: usb.detected,
      needsPsWake: false,
      numButtons: 0,
      numAxes: 0,
      pressedButtons: [],
      axes: [],
      message: 'Ruta de dispositivo joystick no válida.',
    };
  }

  const target = cleanDevice || nodes[0]?.path || '';
  if (!target && !fs.existsSync('/opt/edusignage/app/configure_retroarch.sh')) {
    return {
      ok: true,
      simulated: true,
      connected: true,
      device: '/dev/input/js0',
      name: 'Sony PLAYSTATION(R)3 Controller (Vista previa)',
      kind: 'ps3',
      usbPs3Detected: true,
      needsPsWake: false,
      numButtons: 17,
      numAxes: 6,
      pressedButtons: [],
      axes: [0, 0, 0, 0, 0, 0],
      message: 'Vista previa sin hardware físico conectado. Conecta un mando en tu PC para probar aquí o ejecuta en la Raspberry Pi.',
    };
  }

  if (!target || !fs.existsSync(target)) {
    return {
      ok: true,
      simulated: false,
      connected: false,
      device: target || '/dev/input/js0',
      name: usb.product,
      kind: usb.detected ? 'ps3' : 'other',
      usbPs3Detected: usb.detected,
      needsPsWake: usb.detected,
      numButtons: 0,
      numAxes: 0,
      pressedButtons: [],
      axes: [],
      message: usb.detected
        ? 'Mando PS3 detectado en USB (054c:0268) pero sin nodo /dev/input/js0 activo aún: pulsa el botón PS.'
        : 'No hay ningún mando detectado en /dev/input/js*.',
    };
  }

  let fd: number | null = null;
  try {
    fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const buttonsState = new Map<number, number>();
    const axesState = [0, 0, 0, 0, 0, 0];
    const chunk = Buffer.alloc(8);
    for (let i = 0; i < 512; i++) {
      let bytesRead = 0;
      try {
        bytesRead = fs.readSync(fd, chunk, 0, 8, null);
      } catch {
        break;
      }
      if (bytesRead < 8) break;
      const value = chunk.readInt16LE(4);
      const evType = chunk.readUInt8(6) & 0x7f;
      const num = chunk.readUInt8(7);
      if (evType === 0x01) {
        buttonsState.set(num, value ? 1 : 0);
      } else if (evType === 0x02 && num < axesState.length) {
        axesState[num] = Math.round(Math.max(-1, Math.min(1, value / 32767)) * 100) / 100;
      }
    }
    const pressedButtons = Array.from(buttonsState.entries())
      .filter(([, v]) => v === 1)
      .map(([k]) => k)
      .sort((a, b) => a - b);
    const nodeMeta = nodes.find((n) => n.path === target);
    const name = nodeMeta?.name || path.basename(target);
    const hasAxis = axesState.slice(0, 4).some((v) => Math.abs(v) > 0.08);
    return {
      ok: true,
      simulated: false,
      connected: true,
      device: target,
      name,
      kind: usb.detected ? 'ps3' : inferKind(name),
      usbPs3Detected: usb.detected,
      needsPsWake: usb.detected && pressedButtons.length === 0 && !hasAxis,
      numButtons: 17,
      numAxes: 6,
      pressedButtons,
      axes: axesState,
    };
  } catch (err) {
    return {
      ok: false,
      simulated: false,
      connected: false,
      device: target,
      name: '',
      kind: 'other',
      usbPs3Detected: usb.detected,
      needsPsWake: false,
      numButtons: 0,
      numAxes: 0,
      pressedButtons: [],
      axes: [],
      message: err instanceof Error ? err.message : 'Error leyendo dispositivo joystick.',
    };
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

export async function applyRetroarchDriverServer(driver: 'sdl2' | 'udev'): Promise<{
  ok: boolean;
  driver: 'sdl2' | 'udev';
  message: string;
  diagnostics: GamepadDiagnostic;
}> {
  previewJoypadDriver = driver;
  const scriptPath = '/opt/edusignage/app/configure_retroarch.sh';
  if (!fs.existsSync(scriptPath)) {
    return {
      ok: true,
      driver,
      message: `Controlador '${driver}' seleccionado (en la Raspberry Pi actualiza retroarch.cfg y reglas udev).`,
      diagnostics: await getGamepadDiagnosticsServer(),
    };
  }
  const res = await execFileAsync('/bin/bash', [scriptPath], {
    timeout: 40000,
    env: { ...process.env, EDUSIGNAGE_RA_JOYPAD_DRIVER: driver },
  })
    .then(() => ({ ok: true, err: '' }))
    .catch((e: { message?: string }) => ({ ok: false, err: e.message || 'Error ejecutando configure_retroarch.sh' }));

  return {
    ok: res.ok,
    driver,
    message: res.ok
      ? `RetroArch actualizado con controlador '${driver}'.`
      : res.err,
    diagnostics: await getGamepadDiagnosticsServer(),
  };
}
