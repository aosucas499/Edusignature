import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import type { WebcamEffect, WebcamMode } from '../src/types.ts';

const ALLOWED_MODES = new Set<WebcamMode>(['mirror', 'eyetoy', 'presence', 'photocall']);
const ALLOWED_EFFECTS = new Set<WebcamEffect>(['natural', 'pixel', 'gameboy', 'neon', 'comic']);
const EPHEMERAL_TTL_MS = 90_000;
const MAX_PHOTO_BYTES = 2_500_000;

export interface HallCamState {
  mode: WebcamMode;
  effect: WebcamEffect;
  greeting: string;
  showClock: boolean;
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
  photoTriggerSeq: 0,
  updatedAt: new Date().toISOString(),
};

let ephemeralPhoto: EphemeralPhotoEntry | null = null;

export function getHallCamState(): HallCamState {
  return { ...hallCamState };
}

export function updateHallCamState(patch: {
  mode?: unknown;
  effect?: unknown;
  greeting?: unknown;
  showClock?: unknown;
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
  });
}

export function hasPhysicalWebcamDevice(): boolean {
  try {
    return fs.readdirSync('/dev').some((entry) => /^video\d+$/.test(entry));
  } catch {
    return false;
  }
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
