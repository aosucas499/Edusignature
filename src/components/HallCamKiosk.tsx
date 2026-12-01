import React, { useCallback, useEffect, useState } from 'react';
import type { WebcamEffect, WebcamMode, WebcamPublicConfig } from '../types';
import { HallCamStage } from './HallCamStage';

const ALLOWED_MODES: WebcamMode[] = ['mirror', 'eyetoy', 'presence', 'photocall'];
const ALLOWED_EFFECTS: WebcamEffect[] = ['natural', 'pixel', 'gameboy', 'neon', 'comic'];

export const HallCamKiosk: React.FC = () => {
  const params = new URLSearchParams(window.location.search);
  const initialMode = ALLOWED_MODES.includes(params.get('mode') as WebcamMode)
    ? (params.get('mode') as WebcamMode)
    : 'mirror';
  const initialEffect = ALLOWED_EFFECTS.includes(params.get('effect') as WebcamEffect)
    ? (params.get('effect') as WebcamEffect)
    : 'pixel';

  const [mode, setMode] = useState<WebcamMode>(initialMode);
  const [effect, setEffect] = useState<WebcamEffect>(initialEffect);
  const [greeting, setGreeting] = useState('¡Hola! Muévete frente a la pantalla para interactuar');
  const [schoolName, setSchoolName] = useState('EduSignage Pi');
  const [messages, setMessages] = useState<string[]>([]);
  const [lanBaseUrl, setLanBaseUrl] = useState(window.location.origin);
  const [showClock, setShowClock] = useState(true);
  const [devicePath, setDevicePath] = useState('');
  const [photoSeq, setPhotoSeq] = useState(0);
  const [lastServerUpdated, setLastServerUpdated] = useState('');

  const fetchConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/webcam/public-config');
      if (!res.ok) return;
      const cfg = (await res.json()) as WebcamPublicConfig;
      setSchoolName(cfg.schoolName || 'EduSignage Pi');
      setMessages(Array.isArray(cfg.messages) ? cfg.messages : []);
      setLanBaseUrl(cfg.lanBaseUrl || window.location.origin);
      setGreeting(cfg.greeting || '¡Hola! Muévete frente a la pantalla para interactuar');
      setShowClock(cfg.showClock ?? true);
      setDevicePath(cfg.devicePath || '');
      setPhotoSeq(cfg.photoTriggerSeq || 0);
      if (cfg.updatedAt && cfg.updatedAt !== lastServerUpdated) {
        setLastServerUpdated(cfg.updatedAt);
        setMode(cfg.mode);
        setEffect(cfg.effect);
      }
    } catch {
      // mantener estado local si el servidor se reinicia brevemente
    }
  }, [lastServerUpdated]);

  useEffect(() => {
    void fetchConfig();
    const timer = window.setInterval(() => {
      void fetchConfig();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [fetchConfig]);

  return (
    <main className="w-screen h-screen bg-slate-950 flex items-center justify-center overflow-hidden p-0">
      <div className="w-full h-full max-w-[100vw] max-h-[100vh] flex items-center justify-center">
        <HallCamStage
          mode={mode}
          effect={effect}
          greeting={greeting}
          schoolName={schoolName}
          messages={messages}
          lanBaseUrl={lanBaseUrl}
          showClock={showClock}
          kioskMode
          preferredDevice={devicePath}
          externalPhotoTriggerSeq={photoSeq}
          onModeCycle={setMode}
          onEffectCycle={setEffect}
        />
      </div>
    </main>
  );
};
