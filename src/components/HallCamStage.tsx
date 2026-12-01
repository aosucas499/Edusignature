import { Camera, RefreshCw, Sparkles } from 'lucide-react';
import QRCode from 'qrcode';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { WebcamEffect, WebcamMode } from '../types';

interface HallCamStageProps {
  mode: WebcamMode;
  effect: WebcamEffect;
  greeting: string;
  schoolName: string;
  messages: string[];
  lanBaseUrl: string;
  showClock?: boolean;
  kioskMode?: boolean;
  preferredDevice?: string;
  externalPhotoTriggerSeq?: number;
  onModeCycle?: (nextMode: WebcamMode) => void;
  onEffectCycle?: (nextEffect: WebcamEffect) => void;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
}

interface EyeToyTarget {
  id: number;
  x: number;
  y: number;
  vy: number;
  radius: number;
  kind: 'star' | 'crest' | 'bolt' | 'hazard';
  points: number;
}

interface ScorePopup {
  x: number;
  y: number;
  text: string;
  color: string;
  life: number;
}

const MODE_ORDER: WebcamMode[] = ['mirror', 'eyetoy', 'presence', 'photocall'];
const EFFECT_ORDER: WebcamEffect[] = ['natural', 'pixel', 'gameboy', 'neon', 'comic'];

const MODE_NAMES: Record<WebcamMode, string> = {
  mirror: 'Espejo Mágico',
  eyetoy: 'Juego EyeToy',
  presence: 'Saludo por Presencia',
  photocall: 'Photocall QR',
};

const EFFECT_NAMES: Record<WebcamEffect, string> = {
  natural: 'Natural',
  pixel: 'Pixel-Art 8-bit',
  gameboy: 'GameBoy Retro',
  neon: 'Arcade Neón',
  comic: 'Cómic Pop',
};

const CANVAS_W = 960;
const CANVAS_H = 540;
const MOTION_W = 160;
const MOTION_H = 90;
const GRID_COLS = 16;
const GRID_ROWS = 9;

export const HallCamStage: React.FC<HallCamStageProps> = ({
  mode,
  effect,
  greeting,
  schoolName,
  messages,
  lanBaseUrl,
  showClock = true,
  kioskMode = false,
  preferredDevice = '',
  externalPhotoTriggerSeq = 0,
  onModeCycle,
  onEffectCycle,
}) => {
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mjpegImgRef = useRef<HTMLImageElement | null>(null);
  const simCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const motionCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const filterCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const prevLumaRef = useRef<Uint8Array | null>(null);

  const particlesRef = useRef<Particle[]>([]);
  const targetsRef = useRef<EyeToyTarget[]>([]);
  const popupsRef = useRef<ScorePopup[]>([]);
  const nextTargetIdRef = useRef(1);
  const lastSpawnAtRef = useRef(0);
  const lastMotionAtRef = useRef(Date.now());
  const wasIdleRef = useRef(true);
  const leftZoneHoldRef = useRef(0);
  const rightZoneHoldRef = useRef(0);
  const zoneCooldownUntilRef = useRef(0);
  const flashUntilRef = useRef(0);

  const [sourceKind, setSourceKind] = useState<'camera' | 'v4l2' | 'simulator'>('camera');
  const sourceKindRef = useRef<'camera' | 'v4l2' | 'simulator'>('camera');
  const [forceSimulator, setForceSimulator] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [score, setScore] = useState(0);
  const [bestScore, setBestScore] = useState(0);
  const [combo, setCombo] = useState(1);
  const [presenceActive, setPresenceActive] = useState(true);
  const [visitsCount, setVisitsCount] = useState(1);
  const [messageIndex, setMessageIndex] = useState(0);
  const [clockText, setClockText] = useState(() =>
    new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
  );
  const [leftHoldPct, setLeftHoldPct] = useState(0);
  const [rightHoldPct, setRightHoldPct] = useState(0);

  const [countdown, setCountdown] = useState<number | null>(null);
  const [qrState, setQrState] = useState<{
    qrDataUrl: string;
    downloadUrl: string;
    remainingSec: number;
  } | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);

  const modeRef = useRef(mode);
  const effectRef = useRef(effect);
  const scoreRef = useRef(score);
  const comboRef = useRef(combo);
  const lastComboAtRef = useRef(0);
  const lastSeqRef = useRef(externalPhotoTriggerSeq);

  useEffect(() => {
    modeRef.current = mode;
    if (mode !== 'eyetoy') {
      targetsRef.current = [];
      popupsRef.current = [];
    }
  }, [mode]);

  useEffect(() => {
    effectRef.current = effect;
  }, [effect]);

  useEffect(() => {
    scoreRef.current = score;
    setBestScore((prev) => Math.max(prev, score));
  }, [score]);

  useEffect(() => {
    comboRef.current = combo;
  }, [combo]);

  // Reloj y rotación de mensajes del centro
  useEffect(() => {
    const t = window.setInterval(() => {
      setClockText(new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }));
    }, 1000);
    return () => window.clearInterval(t);
  }, []);

  useEffect(() => {
    if (messages.length <= 1) return;
    const t = window.setInterval(() => {
      setMessageIndex((prev) => (prev + 1) % messages.length);
    }, 7000);
    return () => window.clearInterval(t);
  }, [messages.length]);

  // Cuenta atrás de expiración en RAM del código QR (90s)
  useEffect(() => {
    if (!qrState) return;
    const t = window.setInterval(() => {
      setQrState((prev) => {
        if (!prev) return null;
        if (prev.remainingSec <= 1) return null;
        return { ...prev, remainingSec: prev.remainingSec - 1 };
      });
    }, 1000);
    return () => window.clearInterval(t);
  }, [Boolean(qrState)]);

  useEffect(() => {
    sourceKindRef.current = sourceKind;
  }, [sourceKind]);

  // Inicialización dual: 1) getUserMedia flexible, 2) respaldo V4L2/FFmpeg MJPEG desde la Pi, 3) simulador
  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;
    let v4l2Timeout: number | null = null;

    const stopStreams = () => {
      if (v4l2Timeout !== null) {
        window.clearTimeout(v4l2Timeout);
        v4l2Timeout = null;
      }
      if (stream) {
        stream.getTracks().forEach((tr) => tr.stop());
        stream = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      if (mjpegImgRef.current) {
        mjpegImgRef.current.onload = null;
        mjpegImgRef.current.onerror = null;
        if (mjpegImgRef.current.src) {
          mjpegImgRef.current.removeAttribute('src');
          fetch('/api/webcam/stream/stop', { method: 'POST', keepalive: true }).catch(() => {});
        }
      }
    };

    const startV4l2Fallback = (directReason: string | null) => {
      const img = mjpegImgRef.current;
      if (!img || cancelled) {
        setSourceKind('simulator');
        setCameraError(directReason || 'Sin webcam USB detectada · Simulador activo');
        return;
      }

      const qs = preferredDevice
        ? `?device=${encodeURIComponent(preferredDevice)}&t=${Date.now()}`
        : `?t=${Date.now()}`;
      let settled = false;

      v4l2Timeout = window.setTimeout(() => {
        if (settled || cancelled) return;
        settled = true;
        img.onload = null;
        img.onerror = null;
        img.removeAttribute('src');
        fetch('/api/webcam/stream/stop', { method: 'POST', keepalive: true }).catch(() => {});
        setSourceKind('simulator');
        setCameraError(directReason || 'La webcam USB tardó en responder en V4L2 · Simulador activo');
      }, 4500);

      img.onload = () => {
        if (settled || cancelled) return;
        if (img.naturalWidth > 0) {
          settled = true;
          if (v4l2Timeout !== null) {
            window.clearTimeout(v4l2Timeout);
            v4l2Timeout = null;
          }
          setSourceKind('v4l2');
          setCameraError(null);
        }
      };

      img.onerror = () => {
        if (settled || cancelled) return;
        settled = true;
        if (v4l2Timeout !== null) {
          window.clearTimeout(v4l2Timeout);
          v4l2Timeout = null;
        }
        img.onload = null;
        img.onerror = null;
        img.removeAttribute('src');
        setSourceKind('simulator');
        setCameraError(
          directReason || 'Sin webcam USB física en /dev/video* (o falta ffmpeg) · Simulador activo'
        );
      };

      img.src = `/api/webcam/stream${qs}`;
    };

    const waitForVideoFrames = (videoEl: HTMLVideoElement): Promise<boolean> =>
      new Promise((resolve) => {
        if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
          resolve(true);
          return;
        }
        let done = false;
        const finish = (ok: boolean) => {
          if (done) return;
          done = true;
          videoEl.removeEventListener('loadeddata', onReady);
          videoEl.removeEventListener('canplay', onReady);
          resolve(ok);
        };
        const onReady = () => {
          if (videoEl.videoWidth > 0) finish(true);
        };
        videoEl.addEventListener('loadeddata', onReady);
        videoEl.addEventListener('canplay', onReady);
        window.setTimeout(() => finish(videoEl.videoWidth > 0), 2000);
      });

    const startCamera = async () => {
      stopStreams();
      if (forceSimulator) {
        setSourceKind('simulator');
        setCameraError(null);
        return;
      }

      let directFailureReason: string | null = null;
      const shouldTryDirect = !preferredDevice && Boolean(navigator.mediaDevices?.getUserMedia);

      if (shouldTryDirect && navigator.mediaDevices?.getUserMedia) {
        const attempts: MediaStreamConstraints[] = [
          { video: { width: { ideal: 640 }, height: { ideal: 480 } }, audio: false },
          { video: true, audio: false },
        ];
        for (const constraints of attempts) {
          try {
            stream = await navigator.mediaDevices.getUserMedia(constraints);
            if (cancelled) {
              stream.getTracks().forEach((tr) => tr.stop());
              return;
            }
            const videoEl = videoRef.current;
            if (videoEl) {
              videoEl.srcObject = stream;
              await videoEl.play().catch(() => {});
              const hasFrames = await waitForVideoFrames(videoEl);
              if (hasFrames && !cancelled) {
                setSourceKind('camera');
                setCameraError(null);
                return;
              }
            }
            stream.getTracks().forEach((tr) => tr.stop());
            stream = null;
            directFailureReason = 'Chromium abrió la cámara pero no entregó fotogramas';
          } catch (err) {
            if (stream) {
              stream.getTracks().forEach((tr) => tr.stop());
              stream = null;
            }
            const name = err instanceof Error ? err.name : 'Error';
            directFailureReason =
              name === 'NotAllowedError'
                ? 'Permiso de cámara bloqueado en navegador'
                : name === 'NotFoundError'
                ? 'Chromium no detectó cámara USB directa'
                : `Navegador (${name})`;
          }
        }
      } else if (!preferredDevice && !navigator.mediaDevices?.getUserMedia) {
        directFailureReason = 'Navegador en HTTP remoto; intentando cámara USB de la Pi';
      }

      if (!cancelled) {
        startV4l2Fallback(directFailureReason);
      }
    };

    const handleBeforeUnload = () => {
      if (mjpegImgRef.current?.src) {
        navigator.sendBeacon?.('/api/webcam/stream/stop');
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    void startCamera();

    return () => {
      cancelled = true;
      window.removeEventListener('beforeunload', handleBeforeUnload);
      stopStreams();
    };
  }, [forceSimulator, preferredDevice, retryNonce]);

  const captureAndUploadEphemeral = useCallback(async () => {
    const canvas = displayCanvasRef.current;
    if (!canvas) return;
    setPhotoBusy(true);
    try {
      flashUntilRef.current = Date.now() + 240;
      const imageDataUrl = canvas.toDataURL('image/jpeg', 0.85);
      const res = await fetch('/api/webcam/ephemeral', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl }),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || `HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        token: string;
        expiresInSec: number;
        downloadPath: string;
      };
      const base = lanBaseUrl.replace(/\/+$/, '');
      const downloadUrl = `${base}${data.downloadPath}`;
      const qrDataUrl = await QRCode.toDataURL(downloadUrl, {
        width: 240,
        margin: 1,
        color: { dark: '#0f172a', light: '#ffffff' },
      });
      setQrState({
        qrDataUrl,
        downloadUrl,
        remainingSec: data.expiresInSec || 90,
      });
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Error generando foto QR en RAM');
    } finally {
      setPhotoBusy(false);
    }
  }, [lanBaseUrl]);

  const triggerPhotocall = useCallback(() => {
    if (countdown !== null || photoBusy) return;
    setQrState(null);
    setCountdown(3);
  }, [countdown, photoBusy]);

  useEffect(() => {
    if (countdown === null) return;
    if (countdown <= 0) {
      setCountdown(null);
      void captureAndUploadEphemeral();
      return;
    }
    const timer = window.setTimeout(() => {
      setCountdown((c) => (c !== null ? c - 1 : null));
    }, 850);
    return () => window.clearTimeout(timer);
  }, [countdown, captureAndUploadEphemeral]);

  useEffect(() => {
    if (externalPhotoTriggerSeq > lastSeqRef.current) {
      lastSeqRef.current = externalPhotoTriggerSeq;
      triggerPhotocall();
    }
  }, [externalPhotoTriggerSeq, triggerPhotocall]);

  // Bucle principal Canvas 2D + detección de movimiento por diferencia de fotogramas
  useEffect(() => {
    if (!simCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = 640;
      c.height = 360;
      simCanvasRef.current = c;
    }
    if (!motionCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = MOTION_W;
      c.height = MOTION_H;
      motionCanvasRef.current = c;
    }
    if (!filterCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = 160;
      c.height = 90;
      filterCanvasRef.current = c;
    }

    let rafId = 0;
    let lastFrameTime = 0;
    const simCanvas = simCanvasRef.current;
    const simCtx = simCanvas.getContext('2d');
    const motionCanvas = motionCanvasRef.current;
    const motionCtx = motionCanvas.getContext('2d', { willReadFrequently: true });
    const filterCanvas = filterCanvasRef.current;
    const filterCtx = filterCanvas.getContext('2d', { willReadFrequently: true });

    const drawSyntheticScene = (nowMs: number) => {
      if (!simCtx) return;
      const t = nowMs / 1000;
      const grad = simCtx.createLinearGradient(0, 0, 640, 360);
      grad.addColorStop(0, '#0f172a');
      grad.addColorStop(0.5, '#1e293b');
      grad.addColorStop(1, '#0b1120');
      simCtx.fillStyle = grad;
      simCtx.fillRect(0, 0, 640, 360);

      // Cuadrícula sutil de fondo del hall simulado
      simCtx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
      simCtx.lineWidth = 1;
      for (let x = 0; x < 640; x += 40) {
        simCtx.beginPath();
        simCtx.moveTo(x, 0);
        simCtx.lineTo(x, 360);
        simCtx.stroke();
      }

      // Silueta animada saludando con los brazos para probar movimiento, partículas y EyeToy
      const cx = 320 + Math.sin(t * 1.15) * 145;
      const cy = 225 + Math.cos(t * 2.1) * 14;
      simCtx.fillStyle = '#38bdf8';
      simCtx.beginPath();
      simCtx.arc(cx, cy - 68, 28, 0, Math.PI * 2);
      simCtx.fill();

      simCtx.fillStyle = '#2563eb';
      simCtx.beginPath();
      simCtx.roundRect(cx - 34, cy - 34, 68, 110, 22);
      simCtx.fill();

      const leftWaveY = cy - 55 + Math.sin(t * 4.5) * 48;
      const rightWaveY = cy - 55 + Math.cos(t * 4.2) * 48;
      simCtx.strokeStyle = '#60a5fa';
      simCtx.lineWidth = 18;
      simCtx.lineCap = 'round';
      simCtx.beginPath();
      simCtx.moveTo(cx - 28, cy - 18);
      simCtx.lineTo(cx - 88, leftWaveY);
      simCtx.moveTo(cx + 28, cy - 18);
      simCtx.lineTo(cx + 88, rightWaveY);
      simCtx.stroke();
    };

    const renderFrame = (nowMs: number) => {
      rafId = window.requestAnimationFrame(renderFrame);
      if (nowMs - lastFrameTime < 33) return; // ~30 FPS estable para RPi 3B
      const dt = Math.min(0.08, (nowMs - lastFrameTime) / 1000 || 0.033);
      lastFrameTime = nowMs;

      const canvas = displayCanvasRef.current;
      if (!canvas || !motionCtx || !filterCtx) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const video = videoRef.current;
      const imgEl = mjpegImgRef.current;
      const activeSource = sourceKindRef.current;
      const useRealVideo =
        activeSource === 'camera' && video && video.readyState >= 2 && video.videoWidth > 0;
      const useV4l2Img =
        !useRealVideo && activeSource === 'v4l2' && imgEl && imgEl.naturalWidth > 0;
      const srcEl: CanvasImageSource = useRealVideo ? video : useV4l2Img ? imgEl : simCanvas;
      if (!useRealVideo && !useV4l2Img) {
        drawSyntheticScene(nowMs);
      }

      // 1. Dibujar fotograma espejo en canvas de movimiento (160x90)
      motionCtx.save();
      motionCtx.translate(MOTION_W, 0);
      motionCtx.scale(-1, 1);
      motionCtx.drawImage(srcEl, 0, 0, MOTION_W, MOTION_H);
      motionCtx.restore();

      const mData = motionCtx.getImageData(0, 0, MOTION_W, MOTION_H).data;
      const currLuma = new Uint8Array(MOTION_W * MOTION_H);
      const cellMotion = new Float32Array(GRID_COLS * GRID_ROWS);
      const prevLuma = prevLumaRef.current;
      let totalMovingPixels = 0;

      for (let y = 0; y < MOTION_H; y++) {
        const gy = Math.min(GRID_ROWS - 1, Math.floor((y * GRID_ROWS) / MOTION_H));
        for (let x = 0; x < MOTION_W; x++) {
          const idx = (y * MOTION_W + x) * 4;
          const luma = (mData[idx] * 77 + mData[idx + 1] * 150 + mData[idx + 2] * 29) >> 8;
          const pIdx = y * MOTION_W + x;
          currLuma[pIdx] = luma;
          if (prevLuma && Math.abs(luma - prevLuma[pIdx]) > 24) {
            const gx = Math.min(GRID_COLS - 1, Math.floor((x * GRID_COLS) / MOTION_W));
            cellMotion[gy * GRID_COLS + gx] += 1;
            totalMovingPixels += 1;
          }
        }
      }
      prevLumaRef.current = currLuma;

      const cellsPerBucket = (MOTION_W / GRID_COLS) * (MOTION_H / GRID_ROWS);
      const motionRatio = totalMovingPixels / (MOTION_W * MOTION_H);
      const nowEpoch = Date.now();

      if (motionRatio > 0.015) {
        if (wasIdleRef.current && nowEpoch - lastMotionAtRef.current > 9000) {
          setVisitsCount((v) => v + 1);
        }
        lastMotionAtRef.current = nowEpoch;
        wasIdleRef.current = false;
        setPresenceActive(true);
      } else if (nowEpoch - lastMotionAtRef.current > 8000) {
        wasIdleRef.current = true;
        setPresenceActive(false);
      }

      // 2. Renderizar imagen con el filtro visual seleccionado
      const activeEffect = effectRef.current;
      const activeMode = modeRef.current;

      ctx.save();
      if (activeEffect === 'natural') {
        ctx.translate(CANVAS_W, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(srcEl, 0, 0, CANVAS_W, CANVAS_H);
      } else {
        const fw = activeEffect === 'pixel' ? 96 : activeEffect === 'gameboy' ? 128 : 160;
        const fh = activeEffect === 'pixel' ? 54 : activeEffect === 'gameboy' ? 72 : 90;
        if (filterCanvas.width !== fw || filterCanvas.height !== fh) {
          filterCanvas.width = fw;
          filterCanvas.height = fh;
        }
        filterCtx.save();
        filterCtx.translate(fw, 0);
        filterCtx.scale(-1, 1);
        filterCtx.drawImage(srcEl, 0, 0, fw, fh);
        filterCtx.restore();

        if (activeEffect !== 'pixel') {
          const img = filterCtx.getImageData(0, 0, fw, fh);
          const px = img.data;
          if (activeEffect === 'gameboy') {
            const pal = [
              [15, 56, 15],
              [48, 98, 48],
              [139, 172, 15],
              [155, 188, 15],
            ];
            for (let i = 0; i < px.length; i += 4) {
              const lum = (px[i] * 77 + px[i + 1] * 150 + px[i + 2] * 29) >> 8;
              const tone = pal[Math.min(3, lum >> 6)];
              px[i] = tone[0];
              px[i + 1] = tone[1];
              px[i + 2] = tone[2];
            }
          } else if (activeEffect === 'comic') {
            for (let i = 0; i < px.length; i += 4) {
              px[i] = Math.round(px[i] / 64) * 64;
              px[i + 1] = Math.round(px[i + 1] / 64) * 64;
              px[i + 2] = Math.round(px[i + 2] / 64) * 64;
            }
          } else if (activeEffect === 'neon') {
            const copy = new Uint8ClampedArray(px);
            for (let y = 1; y < fh - 1; y++) {
              for (let x = 1; x < fw - 1; x++) {
                const i = (y * fw + x) * 4;
                const r = (y * fw + (x + 1)) * 4;
                const d = ((y + 1) * fw + x) * 4;
                const edge =
                  Math.abs(copy[i] - copy[r]) +
                  Math.abs(copy[i + 1] - copy[d + 1]) +
                  Math.abs(copy[i + 2] - copy[r + 2]);
                if (edge > 58) {
                  px[i] = 34;
                  px[i + 1] = Math.min(255, edge * 2);
                  px[i + 2] = 245;
                } else {
                  px[i] = copy[i] >> 3;
                  px[i + 1] = copy[i + 1] >> 3;
                  px[i + 2] = Math.min(48, (copy[i + 2] >> 2) + 14);
                }
              }
            }
          }
          filterCtx.putImageData(img, 0, 0);
        }

        ctx.imageSmoothingEnabled = activeEffect === 'comic';
        ctx.drawImage(filterCanvas, 0, 0, fw, fh, 0, 0, CANVAS_W, CANVAS_H);
      }
      ctx.restore();

      // Atenuación suave si Presencia está en espera
      if (activeMode === 'presence' && nowEpoch - lastMotionAtRef.current > 8000) {
        ctx.fillStyle = 'rgba(2, 6, 23, 0.55)';
        ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      }

      // 3. Partículas reactivas al movimiento (Espejo Mágico y acentos)
      const palette = ['#38bdf8', '#34d399', '#facc15', '#f472b6', '#60a5fa'];
      if (activeMode === 'mirror' || activeMode === 'presence') {
        for (let gy = 0; gy < GRID_ROWS; gy++) {
          for (let gx = 0; gx < GRID_COLS; gx++) {
            const intensity = cellMotion[gy * GRID_COLS + gx] / cellsPerBucket;
            if (intensity > 0.14 && particlesRef.current.length < 180) {
              const px = (gx + 0.5) * (CANVAS_W / GRID_COLS) + (Math.random() - 0.5) * 32;
              const py = (gy + 0.5) * (CANVAS_H / GRID_ROWS) + (Math.random() - 0.5) * 32;
              particlesRef.current.push({
                x: px,
                y: py,
                vx: (Math.random() - 0.5) * 90,
                vy: -40 - Math.random() * 80,
                size: 4 + Math.random() * 6,
                color: palette[(gx + gy) % palette.length],
                life: 0,
                maxLife: 0.7 + Math.random() * 0.5,
              });
            }
          }
        }
      }

      // 4. Motor Mini-Juego EyeToy
      if (activeMode === 'eyetoy') {
        if (nowMs - lastSpawnAtRef.current > 780 && targetsRef.current.length < 9) {
          lastSpawnAtRef.current = nowMs;
          const roll = Math.random();
          const kind: EyeToyTarget['kind'] =
            roll > 0.85 ? 'hazard' : roll > 0.7 ? 'bolt' : roll > 0.45 ? 'crest' : 'star';
          targetsRef.current.push({
            id: nextTargetIdRef.current++,
            x: 90 + Math.random() * (CANVAS_W - 180),
            y: -30,
            vy: kind === 'bolt' ? 175 : 110 + Math.random() * 60,
            radius: kind === 'bolt' ? 24 : 28,
            kind,
            points: kind === 'hazard' ? -15 : kind === 'bolt' ? 50 : kind === 'crest' ? 25 : 10,
          });
        }

        const remaining: EyeToyTarget[] = [];
        for (const item of targetsRef.current) {
          item.y += item.vy * dt;
          const gx = Math.max(0, Math.min(GRID_COLS - 1, Math.floor((item.x / CANVAS_W) * GRID_COLS)));
          const gy = Math.max(0, Math.min(GRID_ROWS - 1, Math.floor((item.y / CANVAS_H) * GRID_ROWS)));
          const localIntensity =
            (cellMotion[gy * GRID_COLS + gx] +
              (gx > 0 ? cellMotion[gy * GRID_COLS + gx - 1] : 0) +
              (gx < GRID_COLS - 1 ? cellMotion[gy * GRID_COLS + gx + 1] : 0)) /
            (cellsPerBucket * 2);

          if (item.y > 40 && localIntensity > 0.11) {
            const isRecent = nowEpoch - lastComboAtRef.current < 1900;
            const nextCombo = item.kind === 'hazard' ? 1 : isRecent ? Math.min(5, comboRef.current + 1) : 1;
            if (item.kind !== 'hazard') lastComboAtRef.current = nowEpoch;
            setCombo(nextCombo);
            const delta = item.kind === 'hazard' ? item.points : item.points * nextCombo;
            setScore((s) => Math.max(0, s + delta));

            const burstColor = item.kind === 'hazard' ? '#ef4444' : item.kind === 'bolt' ? '#38bdf8' : '#facc15';
            for (let k = 0; k < 12; k++) {
              const ang = (Math.PI * 2 * k) / 12;
              particlesRef.current.push({
                x: item.x,
                y: item.y,
                vx: Math.cos(ang) * (90 + Math.random() * 80),
                vy: Math.sin(ang) * (90 + Math.random() * 80),
                size: 5,
                color: burstColor,
                life: 0,
                maxLife: 0.55,
              });
            }
            popupsRef.current.push({
              x: item.x,
              y: item.y,
              text: delta > 0 ? `+${delta}${nextCombo > 1 ? ` x${nextCombo}` : ''}` : `${delta}`,
              color: burstColor,
              life: 0,
            });
            continue;
          }

          if (item.y < CANVAS_H + 40) {
            remaining.push(item);
            ctx.save();
            ctx.beginPath();
            ctx.arc(item.x, item.y, item.radius, 0, Math.PI * 2);
            ctx.fillStyle =
              item.kind === 'hazard'
                ? 'rgba(239, 68, 68, 0.9)'
                : item.kind === 'bolt'
                ? 'rgba(14, 165, 233, 0.92)'
                : item.kind === 'crest'
                ? 'rgba(16, 185, 129, 0.92)'
                : 'rgba(250, 204, 21, 0.94)';
            ctx.fill();
            ctx.lineWidth = 3;
            ctx.strokeStyle = '#ffffff';
            ctx.stroke();
            ctx.fillStyle = '#0f172a';
            ctx.font = '700 16px ui-monospace, monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(
              item.kind === 'hazard' ? '!' : item.kind === 'bolt' ? '50' : item.kind === 'crest' ? '25' : '★',
              item.x,
              item.y + 1
            );
            ctx.restore();
          }
        }
        targetsRef.current = remaining;
      }

      // Actualizar y dibujar partículas + popups de puntuación
      const nextParticles: Particle[] = [];
      for (const p of particlesRef.current) {
        p.life += dt;
        if (p.life < p.maxLife) {
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          const alpha = 1 - p.life / p.maxLife;
          ctx.globalAlpha = alpha;
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size * alpha, 0, Math.PI * 2);
          ctx.fill();
          nextParticles.push(p);
        }
      }
      ctx.globalAlpha = 1;
      particlesRef.current = nextParticles;

      const nextPopups: ScorePopup[] = [];
      for (const pop of popupsRef.current) {
        pop.life += dt;
        if (pop.life < 0.8) {
          pop.y -= 42 * dt;
          ctx.save();
          ctx.globalAlpha = 1 - pop.life / 0.8;
          ctx.font = '700 22px ui-monospace, monospace';
          ctx.fillStyle = pop.color;
          ctx.textAlign = 'center';
          ctx.fillText(pop.text, pop.x, pop.y);
          ctx.restore();
          nextPopups.push(pop);
        }
      }
      popupsRef.current = nextPopups;

      // 5. Marco festivo en modo Photocall
      if (activeMode === 'photocall') {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.lineWidth = 6;
        ctx.strokeRect(18, 18, CANVAS_W - 36, CANVAS_H - 36);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
        ctx.fillRect(18, CANVAS_H - 68, CANVAS_W - 36, 50);
        ctx.fillStyle = '#f8fafc';
        ctx.font = '600 18px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(schoolName, 36, CANVAS_H - 38);
        ctx.font = '500 14px ui-monospace, monospace';
        ctx.textAlign = 'right';
        ctx.fillText(new Date().toLocaleDateString('es-ES'), CANVAS_W - 36, CANVAS_H - 38);
        ctx.restore();
      }

      // Flash fotográfico
      if (nowEpoch < flashUntilRef.current) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      }

      // 6. Zonas gestuales sin contacto en esquinas superiores (modo Kiosco)
      if (kioskMode && nowEpoch > zoneCooldownUntilRef.current) {
        const leftMotion =
          (cellMotion[0] + cellMotion[1] + cellMotion[GRID_COLS] + cellMotion[GRID_COLS + 1]) /
          (cellsPerBucket * 4);
        const rightMotion =
          (cellMotion[GRID_COLS - 2] +
            cellMotion[GRID_COLS - 1] +
            cellMotion[GRID_COLS * 2 - 2] +
            cellMotion[GRID_COLS * 2 - 1]) /
          (cellsPerBucket * 4);

        leftZoneHoldRef.current = leftMotion > 0.14 ? Math.min(1.4, leftZoneHoldRef.current + dt) : Math.max(0, leftZoneHoldRef.current - dt * 1.8);
        rightZoneHoldRef.current = rightMotion > 0.14 ? Math.min(1.4, rightZoneHoldRef.current + dt) : Math.max(0, rightZoneHoldRef.current - dt * 1.8);

        setLeftHoldPct(Math.round((leftZoneHoldRef.current / 1.4) * 100));
        setRightHoldPct(Math.round((rightZoneHoldRef.current / 1.4) * 100));

        if (leftZoneHoldRef.current >= 1.4) {
          leftZoneHoldRef.current = 0;
          setLeftHoldPct(0);
          zoneCooldownUntilRef.current = nowEpoch + 2400;
          if (onModeCycle) {
            const nextM = MODE_ORDER[(MODE_ORDER.indexOf(activeMode) + 1) % MODE_ORDER.length];
            onModeCycle(nextM);
          }
        } else if (rightZoneHoldRef.current >= 1.4) {
          rightZoneHoldRef.current = 0;
          setRightHoldPct(0);
          zoneCooldownUntilRef.current = nowEpoch + 2600;
          if (activeMode === 'photocall') {
            triggerPhotocall();
          } else if (onEffectCycle) {
            const nextE = EFFECT_ORDER[(EFFECT_ORDER.indexOf(activeEffect) + 1) % EFFECT_ORDER.length];
            onEffectCycle(nextE);
          }
        }
      }
    };

    rafId = window.requestAnimationFrame(renderFrame);
    return () => window.cancelAnimationFrame(rafId);
  }, [kioskMode, schoolName, onModeCycle, onEffectCycle, triggerPhotocall]);

  return (
    <div className="relative w-full aspect-video rounded-xl overflow-hidden bg-slate-950 border border-slate-200 dark:border-slate-800 select-none">
      <video ref={videoRef} playsInline muted className="hidden" />
      <img ref={mjpegImgRef} alt="" referrerPolicy="no-referrer" className="hidden" />
      <canvas
        ref={displayCanvasRef}
        width={CANVAS_W}
        height={CANVAS_H}
        className="w-full h-full object-cover block"
      />

      {/* Zonas gestuales sin contacto (esquinas superiores en Kiosco) */}
      {kioskMode && (
        <>
          <div className="absolute top-4 left-4 rounded-xl bg-slate-950/75 border border-white/15 px-3.5 py-2 text-white text-xs backdrop-blur-sm">
            <div className="font-medium">Mano aquí: Cambiar modo</div>
            <div className="text-[11px] text-slate-300 font-mono tabular-nums">
              {MODE_NAMES[mode]} · {leftHoldPct}%
            </div>
            <div className="mt-1 h-1 w-full bg-white/15 rounded-full overflow-hidden">
              <div className="h-full bg-sky-400 transition-all duration-75" style={{ width: `${leftHoldPct}%` }} />
            </div>
          </div>

          <div className="absolute top-4 right-4 rounded-xl bg-slate-950/75 border border-white/15 px-3.5 py-2 text-white text-xs text-right backdrop-blur-sm">
            <div className="font-medium">
              {mode === 'photocall' ? 'Mano aquí: Hacer Foto QR' : 'Mano aquí: Cambiar filtro'}
            </div>
            <div className="text-[11px] text-slate-300 font-mono tabular-nums">
              {mode === 'photocall' ? 'Cuenta atrás 3s' : EFFECT_NAMES[effect]} · {rightHoldPct}%
            </div>
            <div className="mt-1 h-1 w-full bg-white/15 rounded-full overflow-hidden">
              <div className="h-full bg-emerald-400 transition-all duration-75" style={{ width: `${rightHoldPct}%` }} />
            </div>
          </div>
        </>
      )}

      {/* Barra de centro y reloj */}
      {showClock && (
        <div
          className={`absolute ${kioskMode ? 'top-4 left-1/2 -translate-x-1/2' : 'top-3 left-3'} rounded-xl bg-slate-950/75 border border-white/15 px-4 py-2 text-white flex items-center gap-4 backdrop-blur-sm`}
        >
          <div>
            <div className="font-display text-sm font-semibold leading-tight">{schoolName}</div>
            <div className="text-[11px] text-slate-300">
              {MODE_NAMES[mode]} · {EFFECT_NAMES[effect]}
            </div>
          </div>
          <div className="font-mono text-lg font-bold tabular-nums">{clockText}</div>
        </div>
      )}

      {/* Marcador EyeToy */}
      {mode === 'eyetoy' && (
        <div className="absolute bottom-12 left-1/2 -translate-x-1/2 rounded-xl bg-slate-950/80 border border-white/15 px-5 py-2.5 text-white flex items-center gap-6 font-mono tabular-nums backdrop-blur-sm">
          <div>
            <span className="text-[11px] text-slate-300 block">Puntuación</span>
            <span className="text-xl font-bold text-amber-300">{score}</span>
          </div>
          <div>
            <span className="text-[11px] text-slate-300 block">Combo</span>
            <span className="text-xl font-bold text-sky-300">x{combo}</span>
          </div>
          <div>
            <span className="text-[11px] text-slate-300 block">Récord sesión</span>
            <span className="text-xl font-bold text-emerald-300">{bestScore}</span>
          </div>
        </div>
      )}

      {/* Banner de Detector de Presencia */}
      {mode === 'presence' && (
        <div className="absolute inset-x-6 bottom-14 flex justify-center">
          <div className="rounded-xl bg-slate-950/82 border border-white/15 px-6 py-4 text-white max-w-2xl text-center backdrop-blur-sm space-y-1">
            <div className="font-display text-xl sm:text-2xl font-bold">
              {presenceActive ? greeting : `${schoolName} · Hall en espera`}
            </div>
            <p className="text-xs sm:text-sm text-slate-200">
              {messages[messageIndex] || 'Acércate a la pantalla para saludar e interactuar.'}
            </p>
            <div className="text-[11px] font-mono tabular-nums text-slate-400 pt-1">
              Interacciones en esta sesión: {visitsCount} · Sin identificación facial
            </div>
          </div>
        </div>
      )}

      {/* Cuenta atrás gigante Photocall */}
      {countdown !== null && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-950/35">
          <div className="w-28 h-28 rounded-full bg-slate-950/90 border-4 border-white text-white flex items-center justify-center font-mono text-5xl font-bold tabular-nums">
            {countdown > 0 ? countdown : 'OK'}
          </div>
        </div>
      )}

      {/* Modal QR Efímero en RAM */}
      {qrState && (
        <div className="absolute inset-0 bg-slate-950/75 flex items-center justify-center p-4 backdrop-blur-sm">
          <div className="bg-white text-slate-900 rounded-xl p-5 max-w-sm w-full text-center space-y-3 border border-slate-200">
            <div className="font-display text-base font-bold">Escanea el QR para descargar tu foto</div>
            <div className="flex justify-center">
              <img
                src={qrState.qrDataUrl}
                alt="Código QR de descarga local"
                referrerPolicy="no-referrer"
                className="w-44 h-44 rounded-lg border border-slate-200"
              />
            </div>
            <div className="font-mono text-xs tabular-nums text-slate-600">
              Disponible en RAM durante {qrState.remainingSec} s · Se borrará automáticamente
            </div>
            <div className="flex items-center justify-center gap-2 pt-1">
              <a
                href={qrState.downloadUrl}
                download="edusignage-hall-cam.jpg"
                className="px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium"
              >
                Descargar ahora
              </a>
              <button
                type="button"
                onClick={() => setQrState(null)}
                className="px-3 py-1.5 rounded-lg border border-slate-300 text-slate-700 text-xs font-medium"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pie informativo de privacidad y controles rápidos en vista previa */}
      <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="rounded-lg bg-slate-950/75 border border-white/10 px-2.5 py-1 text-slate-200 font-mono">
          Cámara en vivo · Sin grabación en disco ·{' '}
          {sourceKind === 'camera'
            ? 'Webcam directa'
            : sourceKind === 'v4l2'
            ? 'Webcam USB Pi (V4L2)'
            : 'Simulador'}
        </div>

        {!kioskMode && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (sourceKind === 'simulator') {
                  setForceSimulator(false);
                  setRetryNonce((n) => n + 1);
                } else {
                  setForceSimulator(true);
                }
              }}
              className="rounded-lg bg-slate-950/80 border border-white/15 px-2.5 py-1 text-white hover:bg-slate-900 flex items-center gap-1 whitespace-nowrap"
            >
              <RefreshCw className="w-3 h-3" />
              <span>{sourceKind === 'simulator' ? 'Probar webcam real' : 'Usar simulador'}</span>
            </button>
            {mode === 'photocall' && (
              <button
                type="button"
                disabled={countdown !== null || photoBusy}
                onClick={triggerPhotocall}
                className="rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 px-2.5 py-1 text-white font-medium flex items-center gap-1 whitespace-nowrap"
              >
                <Camera className="w-3 h-3" />
                <span>Hacer Foto QR</span>
              </button>
            )}
            {mode === 'mirror' && (
              <button
                type="button"
                onClick={() =>
                  onEffectCycle?.(EFFECT_ORDER[(EFFECT_ORDER.indexOf(effect) + 1) % EFFECT_ORDER.length])
                }
                className="rounded-lg bg-slate-950/80 border border-white/15 px-2.5 py-1 text-white hover:bg-slate-900 flex items-center gap-1 whitespace-nowrap"
              >
                <Sparkles className="w-3 h-3" />
                <span>Siguiente filtro</span>
              </button>
            )}
          </div>
        )}
      </div>

      {cameraError && (
        <div className="absolute top-3 right-3 rounded-lg bg-amber-950/85 border border-amber-500/40 px-2.5 py-1 text-[11px] text-amber-200 max-w-xs">
          {cameraError}
        </div>
      )}
    </div>
  );
};
