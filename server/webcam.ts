import { execFileSync, spawn, type ChildProcess } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import type { WebcamDeviceInfo, WebcamEffect, WebcamMode } from '../src/types.ts';

const ALLOWED_MODES = new Set<WebcamMode>(['mirror', 'eyetoy', 'presence', 'photocall']);
const ALLOWED_EFFECTS = new Set<WebcamEffect>(['natural', 'pixel', 'gameboy', 'neon', 'comic']);
const EPHEMERAL_TTL_MS = 90_000;
const MAX_PHOTO_BYTES = 2_500_000;
const VIDEO_DEV_RE = /^\/dev\/video(\d+)$/;
const INTERNAL_SOC_HINTS = ['bcm2835-codec', 'bcm2835-isp', 'rpi-hevc-dec', 'rpivid', 'pispbe', 'fe-stats'];

export interface HallCamState {
  mode: WebcamMode;
  effect: WebcamEffect;
  greeting: string;
  showClock: boolean;
  devicePath: string;
  photoTriggerSeq: number;
  updatedAt: string;
}

interface EphemeralPhotoEntry {
  token: string;
  mime: 'image/jpeg' | 'image/png';
  data: Buffer;
  expiresAt: number;
}

const hallCamState: HallCamState = {
  mode: 'mirror',
  effect: 'pixel',
  greeting: '¡Hola! Muévete frente a la pantalla para interactuar',
  showClock: true,
  devicePath: '',
  photoTriggerSeq: 0,
  updatedAt: new Date().toISOString(),
};

let ephemeralPhoto: EphemeralPhotoEntry | null = null;
let activeStreamProc: ChildProcess | null = null;

function findBinary(name: string): string | null {
  try {
    const out = execFileSync('which', [name], { encoding: 'utf-8', timeout: 1500 }).trim();
    return out || null;
  } catch {
    return null;
  }
}

export function isFfmpegInstalled(): boolean {
  return Boolean(findBinary('ffmpeg'));
}

export function isV4l2CtlInstalled(): boolean {
  return Boolean(findBinary('v4l2-ctl'));
}

export function getHallCamState(): HallCamState {
  return { ...hallCamState };
}

export function updateHallCamState(patch: {
  mode?: unknown;
  effect?: unknown;
  greeting?: unknown;
  showClock?: unknown;
  devicePath?: unknown;
  triggerPhoto?: unknown;
}): HallCamState {
  if (typeof patch.mode === 'string' && ALLOWED_MODES.has(patch.mode as WebcamMode)) {
    hallCamState.mode = patch.mode as WebcamMode;
  }
  if (typeof patch.effect === 'string' && ALLOWED_EFFECTS.has(patch.effect as WebcamEffect)) {
    hallCamState.effect = patch.effect as WebcamEffect;
  }
  if (typeof patch.greeting === 'string') {
    const clean = patch.greeting.trim().slice(0, 140);
    if (clean) hallCamState.greeting = clean;
  }
  if (typeof patch.showClock === 'boolean') {
    hallCamState.showClock = patch.showClock;
  }
  if (typeof patch.devicePath === 'string') {
    const dev = patch.devicePath.trim();
    if (dev === '' || VIDEO_DEV_RE.test(dev)) {
      hallCamState.devicePath = dev;
    }
  }
  if (patch.triggerPhoto === true) {
    hallCamState.mode = 'photocall';
    hallCamState.photoTriggerSeq += 1;
  }
  hallCamState.updatedAt = new Date().toISOString();
  return getHallCamState();
}

export function syncHallCamFromPlayerConfig(config: Record<string, unknown> | undefined): void {
  if (!config) return;
  updateHallCamState({
    mode: config.mode,
    effect: config.effect,
    greeting: config.greeting,
    showClock: typeof config.showClock === 'boolean' ? config.showClock : undefined,
    devicePath: typeof config.devicePath === 'string' ? config.devicePath : undefined,
  });
}

export function listUsbWebcams(): WebcamDeviceInfo[] {
  let entries: string[] = [];
  try {
    entries = fs.readdirSync('/dev').filter((e) => /^video\d+$/.test(e));
  } catch {
    return [];
  }
  entries.sort((a, b) => Number(a.replace('video', '')) - Number(b.replace('video', '')));

  const v4l2Bin = findBinary('v4l2-ctl');
  const seenNames = new Set<string>();
  const devices: WebcamDeviceInfo[] = [];

  for (const entry of entries) {
    const idx = Number(entry.replace('video', ''));
    const devPath = `/dev/${entry}`;
    const sysDir = `/sys/class/video4linux/${entry}`;
    let name = `Cámara USB (${entry})`;
    try {
      const rawName = fs.readFileSync(`${sysDir}/name`, 'utf-8').trim();
      if (rawName) name = rawName;
    } catch {
      // ignore
    }
    const lowName = name.toLowerCase();
    if (INTERNAL_SOC_HINTS.some((h) => lowName.includes(h))) {
      continue;
    }

    let isUsb = idx < 10;
    try {
      const uevent = fs.readFileSync(`${sysDir}/device/uevent`, 'utf-8').toLowerCase();
      isUsb = uevent.includes('usb') || uevent.includes('uvcvideo');
    } catch {
      // ignore
    }

    let driver = 'v4l2';
    let isCap = true;
    if (v4l2Bin) {
      try {
        const info = execFileSync(v4l2Bin, ['--device', devPath, '--info'], {
          encoding: 'utf-8',
          timeout: 1800,
        });
        const drvMatch = info.match(/Driver name\s*:\s*(.+)/);
        if (drvMatch) driver = drvMatch[1].trim();
        const capsMatch = info.match(/Device Caps\s*:\s*([\s\S]*?)(?:\n\S|$)/);
        if (capsMatch) {
          isCap = capsMatch[1].includes('Video Capture');
        }
      } catch {
        // ignore
      }
    } else if (seenNames.has(name)) {
      isCap = false;
    }
    if (!isCap) continue;
    seenNames.add(name);

    let readable = false;
    try {
      fs.accessSync(devPath, fs.constants.R_OK);
      readable = true;
    } catch {
      readable = false;
    }

    devices.push({ path: devPath, name, driver, readable, isUsb });
  }

  devices.sort((a, b) => Number(b.isUsb) - Number(a.isUsb) || a.path.localeCompare(b.path));
  return devices;
}

export function hasPhysicalWebcamDevice(): boolean {
  return listUsbWebcams().length > 0;
}

export function resolveCaptureDevice(requested = ''): WebcamDeviceInfo | null {
  const devices = listUsbWebcams();
  if (devices.length === 0) return null;
  const target = (requested || hallCamState.devicePath || '').trim();
  if (target && VIDEO_DEV_RE.test(target)) {
    const match = devices.find((d) => d.path === target);
    if (match) return match;
  }
  return devices[0];
}

export function stopActiveV4l2Stream(): void {
  if (activeStreamProc && !activeStreamProc.killed) {
    try {
      activeStreamProc.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
  activeStreamProc = null;
}

export function spawnV4l2MjpegProcess(devPath: string, constrained = true): ChildProcess {
  stopActiveV4l2Stream();
  const ffmpegBin = findBinary('ffmpeg');
  if (!ffmpegBin) {
    throw new Error('ffmpeg no está instalado en el sistema.');
  }
  const args = ['-hide_banner', '-loglevel', 'error', '-f', 'v4l2'];
  if (constrained) {
    args.push('-video_size', '640x480', '-framerate', '20');
  }
  args.push('-i', devPath, '-f', 'mjpeg', '-q:v', '7', 'pipe:1');
  const proc = spawn(ffmpegBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  activeStreamProc = proc;
  proc.on('exit', () => {
    if (activeStreamProc === proc) activeStreamProc = null;
  });
  return proc;
}

export function detectLanIp(): string {
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    if (!list) continue;
    for (const iface of list) {
      if (!iface.internal && iface.family === 'IPv4') {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

export function saveEphemeralPhoto(imageDataUrl: string): {
  token: string;
  expiresInSec: number;
  downloadPath: string;
} {
  const match = String(imageDataUrl || '').match(/^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    throw new Error('Formato de captura inválido (solo JPEG o PNG en base64).');
  }
  const mime = match[1] as 'image/jpeg' | 'image/png';
  const buf = Buffer.from(match[2], 'base64');
  if (buf.length === 0 || buf.length > MAX_PHOTO_BYTES) {
    throw new Error('Tamaño de captura fuera de límite (máximo 2,5 MB en RAM).');
  }
  const token = crypto.randomBytes(16).toString('hex');
  ephemeralPhoto = {
    token,
    mime,
    data: buf,
    expiresAt: Date.now() + EPHEMERAL_TTL_MS,
  };
  return {
    token,
    expiresInSec: Math.round(EPHEMERAL_TTL_MS / 1000),
    downloadPath: `/api/webcam/ephemeral/${token}`,
  };
}

export function getEphemeralPhoto(token: string): { mime: 'image/jpeg' | 'image/png'; data: Buffer } | null {
  if (!ephemeralPhoto) return null;
  if (Date.now() > ephemeralPhoto.expiresAt) {
    ephemeralPhoto = null;
    return null;
  }
  const a = Buffer.from(String(token || ''), 'utf-8');
  const b = Buffer.from(ephemeralPhoto.token, 'utf-8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  return { mime: ephemeralPhoto.mime, data: ephemeralPhoto.data };
}

export function clearEphemeralPhoto(): void {
  ephemeralPhoto = null;
}
