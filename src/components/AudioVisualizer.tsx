import { useEffect, useRef, useState, useCallback } from 'react';
import * as Tone from 'tone';
import { audioManager } from '../audio/AudioManager';
import type { TrackState } from '../types';
import { buildTrackMonoliths } from './monolithBuilder';
import { MonolithScene } from './MonolithScene';
import './AudioVisualizer.css';

interface AudioVisualizerProps {
  title: string;
  subtitle?: string | null;
  track?: TrackState | null;
  isPlaying: boolean;
  onTogglePlay: () => void | Promise<void>;
  onClose: () => void;
}

interface NativeTapNodes {
  source: AudioNode;
  analyserMono: AnalyserNode;
}

// Iconic 2x2 Doom Loop grid positions
const QUAD_RINGS: { dx: number; dy: number }[] = [
  { dx: -1, dy: -1 }, // top-left
  { dx: 1, dy: -1 },  // top-right
  { dx: 1, dy: 1 },   // bottom-right
  { dx: -1, dy: 1 },  // bottom-left
];

function unwrapNativeContext(context: Tone.BaseContext): AudioContext | null {
  const raw = context.rawContext as unknown as { _nativeContext?: AudioContext } & AudioContext;
  if (!raw) return null;
  if (typeof BaseAudioContext !== 'undefined' && raw instanceof BaseAudioContext) {
    return raw as AudioContext;
  }
  if (raw._nativeContext) {
    return raw._nativeContext;
  }
  return null;
}

function unwrapNativeNode(toneNode: Tone.ToneAudioNode): AudioNode | null {
  const inner = (toneNode.output ?? toneNode) as unknown as {
    _nativeAudioNode?: AudioNode;
    _nativeNode?: AudioNode;
  } & AudioNode;
  if (!inner) return null;
  if (typeof AudioNode !== 'undefined' && inner instanceof AudioNode) {
    return inner;
  }
  if (inner._nativeAudioNode) return inner._nativeAudioNode;
  if (inner._nativeNode) return inner._nativeNode;
  return null;
}

export default function AudioVisualizer({
  title,
  subtitle,
  track,
  isPlaying,
  onTogglePlay,
  onClose,
}: AudioVisualizerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<MonolithScene | null>(null);

  const [showMonoliths, setShowMonoliths] = useState(true);
  const [showRings, setShowRings] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);

  const showMonolithsRef = useRef(showMonoliths);
  const showRingsRef = useRef(showRings);
  const isPlayingRef = useRef(isPlaying);
  const trackRef = useRef<TrackState | null | undefined>(track);
  const hideHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    showMonolithsRef.current = showMonoliths;
  }, [showMonoliths]);

  useEffect(() => {
    showRingsRef.current = showRings;
  }, [showRings]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    trackRef.current = track;
    if (sceneRef.current) {
      sceneRef.current.setGeometry(buildTrackMonoliths(track));
    }
  }, [track]);

  const wakeHud = useCallback(() => {
    setHudVisible(true);
    if (hideHudTimerRef.current) {
      clearTimeout(hideHudTimerRef.current);
    }
    hideHudTimerRef.current = setTimeout(() => {
      setHudVisible(false);
    }, 2600);
  }, []);

  useEffect(() => {
    hideHudTimerRef.current = setTimeout(() => {
      setHudVisible(false);
    }, 2600);
    return () => {
      if (hideHudTimerRef.current) {
        clearTimeout(hideHudTimerRef.current);
      }
    };
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (el.requestFullscreen) {
        await el.requestFullscreen();
      }
    } catch {
      // Fullscreen may be unsupported or blocked on some mobile browsers
    }
  }, []);

  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  // Keyboard shortcuts while visualiser is open
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;

      if (e.key === 'Escape') {
        if (!document.fullscreenElement) {
          e.preventDefault();
          onClose();
        }
        return;
      }
      if (e.key === 'b' || e.key === 'B') {
        setShowMonoliths((prev) => !prev);
        wakeHud();
      } else if (e.key === 'l' || e.key === 'L') {
        setShowRings((prev) => !prev);
        wakeHud();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === 'h' || e.key === 'H') {
        setShowLabels((prev) => !prev);
        wakeHud();
      } else if (e.key === ' ') {
        e.preventDefault();
        onTogglePlay();
        wakeHud();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, onTogglePlay, toggleFullscreen, wakeHud]);

  // Prevent background page scroll while overlay is mounted
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  // WebGL 3D Monolith Scene + 2D Rings / CRT Static overlay loop
  useEffect(() => {
    const glCanvas = glCanvasRef.current;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const scene = glCanvas ? MonolithScene.create(glCanvas) : null;
    sceneRef.current = scene;
    if (scene) {
      scene.setGeometry(buildTrackMonoliths(trackRef.current));
    }

    let tapNodes: NativeTapNodes | null = null;
    let lastToneTap: Tone.Gain | null = null;

    const disconnectTap = () => {
      if (!tapNodes) return;
      try {
        tapNodes.source.disconnect(tapNodes.analyserMono);
      } catch { /* ignore */ }
      tapNodes = null;
      lastToneTap = null;
    };

    const ensureAudioTap = (): NativeTapNodes | null => {
      const currentToneTap = audioManager.getMasterTap();
      if (tapNodes && lastToneTap === currentToneTap) {
        return tapNodes;
      }
      disconnectTap();

      const nativeCtx = unwrapNativeContext(Tone.getContext());
      const nativeSource = unwrapNativeNode(currentToneTap);
      if (!nativeCtx || !nativeSource) return null;

      try {
        const analyserMono = nativeCtx.createAnalyser();
        analyserMono.fftSize = 512;
        analyserMono.smoothingTimeConstant = 0.86;
        nativeSource.connect(analyserMono);

        tapNodes = {
          source: nativeSource,
          analyserMono,
        };
        lastToneTap = currentToneTap;
        return tapNodes;
      } catch {
        disconnectTap();
        return null;
      }
    };

    // Pre-allocated typed arrays
    const freqBins = new Uint8Array(256);
    const prevFreqBins = new Uint8Array(256);
    const timeMono = new Float32Array(512);

    // Smoothed energy bands + spectral flux + rolling baseline so musical changes pop at any volume
    let smoothLow = 0;
    let smoothMid = 0;
    let smoothHigh = 0;
    let smoothRms = 0;
    let smoothFlux = 0;
    let baselineRms = 0.08;
    let baselineLow = 0.15;
    let baselineMid = 0.12;
    let baselineHigh = 0.06;
    let baselineFlux = 0.025;
    let yawAngle = -0.55;
    let lastTime = performance.now();

    // Fine-grained 1:1 tiled static buffer (256x256 tile stamped with random offset = crisp fine grain on 4K)
    const tileSize = 256;
    const staticCanvas = document.createElement('canvas');
    staticCanvas.width = tileSize;
    staticCanvas.height = tileSize;
    const staticCtx = staticCanvas.getContext('2d');
    const staticImageData = staticCtx ? staticCtx.createImageData(tileSize, tileSize) : null;
    const staticPixels = staticImageData ? staticImageData.data : null;
    let staticPattern: CanvasPattern | null = null;
    let staticAccum = 0;
    let rngState = 0x9e3779b9;

    const nextRand = () => {
      let s = rngState;
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      rngState = s;
      return (s >>> 0) / 4294967296;
    };

    const refreshStaticFrame = () => {
      if (!staticCtx || !staticImageData || !staticPixels) return;
      let s = rngState;
      for (let y = 0; y < tileSize; y++) {
        // Subtle 2px CRT scanline rhythm baked into the grain tile
        const scanMul = (y & 1) === 0 ? 1.0 : 0.62;
        const rowOffset = y * tileSize * 4;
        for (let x = 0; x < tileSize; x++) {
          s ^= s << 13;
          s ^= s >>> 17;
          s ^= s << 5;
          const v = (s >>> 24) / 255;
          const grain = Math.pow(v, 2.35) * scanMul;
          const idx = rowOffset + x * 4;
          staticPixels[idx] = Math.round(grain * 112);
          staticPixels[idx + 1] = Math.round(grain * 224);
          staticPixels[idx + 2] = Math.round(grain * 204);
          staticPixels[idx + 3] = Math.round(grain * 255);
        }
      }
      rngState = s;
      staticCtx.putImageData(staticImageData, 0, 0);
      staticPattern = ctx.createPattern(staticCanvas, 'repeat');
    };

    refreshStaticFrame();

    // Thin, organic CRT tracking / RF interference bands with irregular wandering motion
    const scanBands: {
      y: number;
      vel: number;
      targetVel: number;
      retargetIn: number;
      thicknessPx: number;
      band: 'low' | 'mid' | 'high';
    }[] = [
      { y: 0.22, vel: 0.015, targetVel: 0.02, retargetIn: 0.9, thicknessPx: 14, band: 'low' },
      { y: 0.64, vel: -0.02, targetVel: -0.01, retargetIn: 1.4, thicknessPx: 9, band: 'mid' },
      { y: 0.81, vel: 0.03, targetVel: -0.025, retargetIn: 0.6, thicknessPx: 6, band: 'high' },
    ];

    let width = 0;
    let height = 0;
    let dpr = 1;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = window.innerWidth;
      height = window.innerHeight;
      const pw = Math.max(1, Math.floor(width * dpr));
      const ph = Math.max(1, Math.floor(height * dpr));

      canvas.width = pw;
      canvas.height = ph;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (glCanvas && scene) {
        glCanvas.width = pw;
        glCanvas.height = ph;
        glCanvas.style.width = `${width}px`;
        glCanvas.style.height = `${height}px`;
        scene.resize(pw, ph);
      }
    };

    resize();
    window.addEventListener('resize', resize);

    const drawQuadLogoRings = (cx: number, cy: number) => {
      const minDim = Math.min(width, height);
      const radius = minDim * 0.155;
      const spacing = radius * 1.24;
      const strokeW = Math.max(7, radius * 0.19);

      ctx.save();
      ctx.strokeStyle = '#5ab4ac';
      ctx.lineWidth = strokeW;
      for (let i = 0; i < QUAD_RINGS.length; i++) {
        const ring = QUAD_RINGS[i];
        const rx = cx + ring.dx * spacing;
        const ry = cy + ring.dy * spacing;
        ctx.beginPath();
        ctx.arc(rx, ry, radius, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    };

    const drawGreenStatic = (dt: number, hasAudio: boolean) => {
      if (!staticCtx) return;

      staticAccum += dt;
      if (staticAccum >= 1 / 24) {
        staticAccum = 0;
        refreshStaticFrame();
      }

      let rmsDrive = 0;
      let lowDrive = 0;
      let midDrive = 0;
      let highDrive = 0;
      let fluxDrive = 0;

      if (hasAudio) {
        const rmsSurge = Math.max(0, (smoothRms - baselineRms * 0.65) / Math.max(0.025, baselineRms));
        const lowSurge = Math.max(0, (smoothLow - baselineLow * 0.68) / Math.max(0.04, baselineLow));
        const midSurge = Math.max(0, (smoothMid - baselineMid * 0.68) / Math.max(0.035, baselineMid));
        const highSurge = Math.max(0, (smoothHigh - baselineHigh * 0.6) / Math.max(0.018, baselineHigh));
        const fluxSurge = Math.max(0, (smoothFlux - baselineFlux * 0.6) / Math.max(0.012, baselineFlux));

        rmsDrive = Math.min(1, smoothRms * 1.55 + rmsSurge * 0.8);
        lowDrive = Math.min(1, smoothLow * 0.9 + lowSurge * 0.85);
        midDrive = Math.min(1, smoothMid * 1.0 + midSurge * 0.85);
        highDrive = Math.min(1, smoothHigh * 1.45 + highSurge * 0.95);
        fluxDrive = Math.min(1, smoothFlux * 4.5 + fluxSurge * 0.9);
      }

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      // 1. Fine-grained 1:1 tiled green TV static driven by loudness, harmonic flux, and high-end shimmer
      if (staticPattern) {
        const staticAlpha = hasAudio
          ? 0.035 + rmsDrive * 0.16 + fluxDrive * 0.14 + highDrive * 0.09
          : 0.02;
        ctx.globalAlpha = Math.min(0.36, staticAlpha);
        const ox = Math.floor(nextRand() * tileSize);
        const oy = Math.floor(nextRand() * tileSize);
        ctx.translate(-ox, -oy);
        ctx.fillStyle = staticPattern;
        ctx.fillRect(ox, oy, width + tileSize, height + tileSize);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      // 2. Thin, gritty CRT tracking bands (clustered 1px noisy lines, unpredictable drift/slips)
      for (let i = 0; i < scanBands.length; i++) {
        const b = scanBands[i];
        const energy =
          b.band === 'low' ? lowDrive : b.band === 'mid' ? midDrive : highDrive;

        b.retargetIn -= dt;
        if (b.retargetIn <= 0) {
          b.retargetIn = 0.35 + nextRand() * 1.9;
          const r = nextRand();
          if (r < 0.25) {
            b.targetVel = (nextRand() - 0.5) * 0.015;
          } else {
            b.targetVel = (nextRand() - 0.5) * (0.14 + energy * 0.18);
          }
        }
        b.vel += (b.targetVel - b.vel) * Math.min(1, dt * 3.5);
        b.y += b.vel * dt;

        if (hasAudio && energy > 0.45 && nextRand() < dt * (1.2 + energy * 3.5)) {
          b.y += (nextRand() - 0.5) * (0.04 + energy * 0.12);
        }

        if (b.y > 1.05) b.y -= 1.1;
        if (b.y < -0.05) b.y += 1.1;

        const baseIntensity = hasAudio ? 0.008 + energy * 0.062 : 0.004;
        if (baseIntensity <= 0.003) continue;

        const centerY = b.y * height;
        const spread = b.thicknessPx * (0.7 + energy * 0.85);
        const lineCount = Math.max(2, Math.floor(2 + energy * 6));

        for (let k = 0; k < lineCount; k++) {
          const offset = ((nextRand() + nextRand()) - 1) * spread;
          const ly = Math.floor(centerY + offset);
          const falloff = 1 - Math.min(1, Math.abs(offset) / Math.max(1, spread));
          const lineAlpha = baseIntensity * falloff * (0.35 + nextRand() * 0.85);
          if (lineAlpha < 0.005) continue;

          ctx.globalAlpha = Math.min(0.09, lineAlpha);
          ctx.fillStyle = nextRand() > 0.3 ? '#5ab4ac' : '#8ce0d7';

          if (nextRand() < 0.45) {
            ctx.fillRect(0, ly, width, 1);
          } else {
            const segW = width * (0.15 + nextRand() * 0.55);
            const segX = nextRand() * (width - segW * 0.4) - segW * 0.2;
            ctx.fillRect(segX, ly, segW, 1);
          }
        }
      }

      // 3. Sparse razor-thin 1px horizontal interference streaks triggered by mid/high swells
      if (hasAudio && (highDrive > 0.15 || midDrive > 0.25)) {
        const streakCount = Math.min(10, Math.floor(1 + highDrive * 6 + midDrive * 3));
        for (let i = 0; i < streakCount; i++) {
          const ly = Math.floor(nextRand() * height);
          const streakAlpha = (0.015 + highDrive * 0.06) * (0.3 + nextRand() * 0.7);
          ctx.globalAlpha = Math.min(0.085, streakAlpha);
          ctx.fillStyle = nextRand() > 0.4 ? '#6ecbc2' : '#a8ebe4';
          if (nextRand() < 0.3) {
            ctx.fillRect(0, ly, width, 1);
          } else {
            const segW = width * (0.06 + nextRand() * 0.35);
            const segX = nextRand() * width;
            ctx.fillRect(segX, ly, segW, 1);
          }
        }
      }

      ctx.restore();
    };

    let rafId: number | null = null;
    let isDisposed = false;

    const render = (now: number) => {
      if (isDisposed) return;

      if (document.hidden) {
        rafId = null;
        return;
      }

      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const playing = isPlayingRef.current;
      const nodes = playing ? ensureAudioTap() : tapNodes;
      let hasAudio = false;

      if (nodes && playing) {
        nodes.analyserMono.getByteFrequencyData(freqBins);
        nodes.analyserMono.getFloatTimeDomainData(timeMono);

        let sumSq = 0;
        for (let i = 0; i < timeMono.length; i += 2) {
          sumSq += timeMono[i] * timeMono[i];
        }
        const rms = Math.sqrt(sumSq / (timeMono.length / 2));

        let lowSum = 0;
        for (let i = 1; i < 16; i++) lowSum += freqBins[i];
        let midSum = 0;
        for (let i = 16; i < 72; i++) midSum += freqBins[i];
        let highSum = 0;
        for (let i = 72; i < 180; i++) highSum += freqBins[i];

        const low = lowSum / (15 * 255);
        const mid = midSum / (56 * 255);
        const high = highSum / (108 * 255);

        // Spectral flux: positive frame-to-frame change across bins (catches chord changes,
        // note attacks, and filter sweeps even when overall volume stays steady)
        let fluxSum = 0;
        for (let i = 1; i < 180; i++) {
          const diff = freqBins[i] - prevFreqBins[i];
          if (diff > 0) fluxSum += diff;
          prevFreqBins[i] = freqBins[i];
        }
        const flux = fluxSum / (179 * 255);

        // Fast attack, gentler release so musical hits visibly flare the grain then settle
        const attack = 1 - Math.exp(-dt * 12.0);
        const fluxRate = flux > smoothFlux ? 1 - Math.exp(-dt * 18.0) : 1 - Math.exp(-dt * 5.0);
        smoothLow += (low - smoothLow) * attack;
        smoothMid += (mid - smoothMid) * attack;
        smoothHigh += (high - smoothHigh) * attack;
        smoothRms += (rms - smoothRms) * attack;
        smoothFlux += (flux - smoothFlux) * fluxRate;

        const baseFollow = 1 - Math.exp(-dt * 0.45);
        baselineRms += (smoothRms - baselineRms) * baseFollow;
        baselineLow += (smoothLow - baselineLow) * baseFollow;
        baselineMid += (smoothMid - baselineMid) * baseFollow;
        baselineHigh += (smoothHigh - baselineHigh) * baseFollow;
        baselineFlux += (smoothFlux - baselineFlux) * baseFollow;
        hasAudio = true;
      } else {
        const decay = 1 - Math.exp(-dt * 4);
        smoothLow *= 1 - decay;
        smoothMid *= 1 - decay;
        smoothHigh *= 1 - decay;
        smoothRms *= 1 - decay;
        smoothFlux *= 1 - decay;
      }

      // Very slow, continuous Y-axis rotation (~1 full orbit every ~2.5 minutes)
      yawAngle += dt * 0.042;

      // 1. Real WebGL 3D brutalist monolith sculpture
      if (scene) {
        if (showMonolithsRef.current) {
          scene.render(yawAngle, Math.min(1, smoothRms * 1.6));
        } else {
          scene.clearOnly();
        }
      }

      // 2. Transparent 2D overlay: 4 Doom Loop rings + fine green TV static & scan lines
      ctx.clearRect(0, 0, width, height);
      if (showRingsRef.current) {
        drawQuadLogoRings(width * 0.5, height * 0.5);
      }
      drawGreenStatic(dt, hasAudio);

      rafId = requestAnimationFrame(render);
    };

    const handleVisibility = () => {
      if (!document.hidden && !isDisposed && rafId === null) {
        lastTime = performance.now();
        rafId = requestAnimationFrame(render);
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);
    rafId = requestAnimationFrame(render);

    return () => {
      isDisposed = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', handleVisibility);
      disconnectTap();
      if (scene) {
        scene.dispose();
        sceneRef.current = null;
      }
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className={`visualizer-overlay ${hudVisible ? 'hud-visible' : 'hud-hidden'}`}
      onMouseMove={wakeHud}
      onTouchStart={wakeHud}
      role="dialog"
      aria-modal="true"
      aria-label="Audio Visualiser"
    >
      <canvas ref={glCanvasRef} className="visualizer-canvas visualizer-canvas-3d" />
      <canvas ref={canvasRef} className="visualizer-canvas visualizer-canvas-2d" />

      {showLabels && (
        <div className="visualizer-watermark" aria-hidden="true">
          <div className="visualizer-title">{title}</div>
          <div className="visualizer-subtitle">
            {subtitle ? `${subtitle} · ` : ''}doomloop.cc
          </div>
        </div>
      )}

      <div className="visualizer-hud-top visualizer-hud-right-only">
        <div className="visualizer-actions">
          <button
            type="button"
            className="visualizer-icon-btn"
            onClick={() => {
              onTogglePlay();
              wakeHud();
            }}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
          >
            {isPlaying ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                <rect x="6" y="4" width="4" height="16" rx="1" />
                <rect x="14" y="4" width="4" height="16" rx="1" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                <polygon points="6 4 20 12 6 20 6 4" />
              </svg>
            )}
          </button>

          <button
            type="button"
            className={`visualizer-icon-btn ${showRings ? 'active' : ''}`}
            onClick={() => {
              setShowRings((prev) => !prev);
              wakeHud();
            }}
            aria-label={showRings ? 'Hide Doom Loop rings' : 'Show Doom Loop rings'}
            aria-pressed={showRings}
            title="Toggle loops (L)"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="7.5" cy="7.5" r="3.5" />
              <circle cx="16.5" cy="7.5" r="3.5" />
              <circle cx="7.5" cy="16.5" r="3.5" />
              <circle cx="16.5" cy="16.5" r="3.5" />
            </svg>
          </button>

          <button
            type="button"
            className={`visualizer-icon-btn ${showMonoliths ? 'active' : ''}`}
            onClick={() => {
              setShowMonoliths((prev) => !prev);
              wakeHud();
            }}
            aria-label={showMonoliths ? 'Hide 3D monoliths' : 'Show 3D monoliths'}
            aria-pressed={showMonoliths}
            title="Toggle 3D monoliths (B)"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" />
              <path d="M12 12l8-4.5" />
              <path d="M12 12v9" />
              <path d="M12 12L4 7.5" />
            </svg>
          </button>

          <button
            type="button"
            className={`visualizer-icon-btn ${showLabels ? 'active' : ''}`}
            onClick={() => {
              setShowLabels((prev) => !prev);
              wakeHud();
            }}
            aria-label={showLabels ? 'Hide title overlay' : 'Show title overlay'}
            aria-pressed={showLabels}
            title="Toggle title overlay (H)"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 7V4h16v3" />
              <path d="M9 20h6" />
              <path d="M12 4v16" />
            </svg>
          </button>

          <button
            type="button"
            className="visualizer-icon-btn"
            onClick={() => {
              toggleFullscreen();
              wakeHud();
            }}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            title="Toggle fullscreen (F)"
          >
            {isFullscreen ? (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="4 14 10 14 10 20" />
                <polyline points="20 10 14 10 14 4" />
                <line x1="14" y1="10" x2="21" y2="3" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            ) : (
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            )}
          </button>

          <button
            type="button"
            className="visualizer-icon-btn"
            onClick={onClose}
            aria-label="Close visualiser"
            title="Close (Esc)"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </div>

      {!isPlaying && (
        <button
          type="button"
          className="visualizer-paused-pill"
          onClick={() => {
            onTogglePlay();
            wakeHud();
          }}
        >
          Press Space or click to play
        </button>
      )}
    </div>
  );
}
