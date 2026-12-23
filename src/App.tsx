import { useState, useRef, useEffect, useCallback } from 'react'
import { Routes, Route, Navigate, useNavigate, useParams, useLocation } from 'react-router-dom';
import ReactMarkdown from 'react-markdown'
import { Chord, Note } from '@tonaljs/tonal'
import './App.css'
import { useAppState } from './state/AppContext'
import { audioManager } from './audio/AudioManager'
import { audioRecorder } from './audio/AudioRecorder'
import { mixPlayer } from './audio/MixPlayer'
import type { SoundState, TrackState, LFOType, MixState, SoundGroupState, ArpPattern } from './types'
import { getTrackItems, getTrackGranulatorParams, getMaxCrossFadeMinutes, MIN_OCTAVE, MAX_OCTAVE, normalizeStepNotes, parseStepNote, canTransposeStep, transposeStepNotes } from './types'
import type { NoiseColor, OscillatorType } from './audio/AudioEngine'
import { aboutMarkdown } from './AboutContent'
import { privacyMarkdown } from './PrivacyContent'
import { Slider } from './components/Slider'
import { ControlLabel } from './components/ControlLabel'
import { RateSlider } from './components/RateSlider'
import { MobileActionMenu } from './components/MobileActionMenu'
import { EmbedModal } from './components/EmbedModal'
import { EmbedPlayer } from './components/EmbedPlayer'
import { decodeEmbedPayload, type EmbeddedMixPayload } from './utils/embed'
import { consumePendingOptOutToast, getPlaybackSourceForPath, handleAnalyticsOptOutFromUrl, initAnalytics, trackPageView, trackPlayback } from './utils/analytics'

function exportTrackJson(track: TrackState) {
  const { id, name, author, notes, ...rest } = track;
  const ordered = { id, name, author: author || '', notes: notes || '', ...rest };
  const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(ordered, null, 2));
  const downloadAnchorNode = document.createElement('a');
  downloadAnchorNode.setAttribute("href", dataStr);
  downloadAnchorNode.setAttribute("download", `${track.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.json`);
  document.body.appendChild(downloadAnchorNode);
  downloadAnchorNode.click();
  downloadAnchorNode.remove();
}

function exportMixJson(mix: MixState, savedTracks: TrackState[]) {
  const trackIdsInMix = new Set(mix.items.map(item => item.trackId));
  const bundledTracks = savedTracks.filter(track => trackIdsInMix.has(track.id));
  const exportPayload = { type: 'doom-loop-mix', mix, tracks: bundledTracks };
  const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(exportPayload, null, 2));
  const downloadAnchorNode = document.createElement('a');
  downloadAnchorNode.setAttribute("href", dataStr);
  downloadAnchorNode.setAttribute("download", `${mix.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.json`);
  document.body.appendChild(downloadAnchorNode);
  downloadAnchorNode.click();
  downloadAnchorNode.remove();
}

function formatPercentDisplay(val: number): string {
  const p = Math.round((val || 0) * 100);
  return `${p}%`;
}

function formatTrackByline(track: Pick<TrackState, 'author' | 'ai'>): string | null {
  const aiSuffix = track.ai === 'all' ? '(AI)' : track.ai === 'some' ? '(with AI)' : '';
  const author = track.author?.trim();
  if (author && aiSuffix) return `${author} ${aiSuffix}`;
  if (author) return author;
  if (aiSuffix) return aiSuffix;
  return null;
}

function formatSecondsDisplay(sec: number): string {
  const s = sec || 0;
  if (s < 1) return `${+(s.toFixed(2))}s`;
  if (s < 60) return `${+(s.toFixed(1))}s`;
  const mins = Math.floor(s / 60);
  const remSec = Math.round(s % 60);
  return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
}

function formatFreqDisplay(freq: number): string {
  const f = freq || 0;
  if (f >= 1000) {
    const k = f / 1000;
    return `${+(k.toFixed(k % 1 === 0 ? 0 : 1))} kHz`;
  }
  return `${Math.round(f)} Hz`;
}

function formatPanDisplay(pan: number): string {
  const p = pan || 0;
  if (Math.abs(p) < 0.02) return 'C';
  if (p < 0) return `${Math.round(Math.abs(p) * 100)}% L`;
  return `${Math.round(p * 100)}% R`;
}

function formatDetuneDisplay(cents: number): string {
  const c = cents || 0;
  if (c === 0) return '0 ct';
  if (c > 0) return `+${c} ct`;
  return `${c} ct`;
}

function formatRatioDisplay(val: number): string {
  return `${+((val || 0).toFixed(2))}x`;
}

function formatOctavesDisplay(val: number): string {
  return `${+((val || 0).toFixed(1))} oct`;
}

const PlayIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>
)

const PauseIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" /></svg>
)

function PlaybackProgressBar({ visible, mixItemId }: { visible: boolean; mixItemId?: string }) {
  const fillRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // When hidden, stop updating so the bar fades out at its last position
    if (!visible) return;
    let raf = 0;
    const update = () => {
      const p = mixItemId ? mixPlayer.getItemProgress(mixItemId) : mixPlayer.getMixProgress();
      if (fillRef.current) fillRef.current.style.width = `${p * 100}%`;
      raf = requestAnimationFrame(update);
    };
    update();
    return () => cancelAnimationFrame(raf);
  }, [visible, mixItemId]);

  return (
    <div className={`playback-progress ${visible ? 'visible' : ''}`} aria-hidden="true">
      <div className="playback-progress-fill" ref={fillRef} />
    </div>
  );
}

const TrashIcon = () => (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 6h18" />
        <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
        <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
        <line x1="10" y1="11" x2="10" y2="17" />
        <line x1="14" y1="11" x2="14" y2="17" />
      </svg>
      )

const DuplicateIcon = () => (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        <line x1="12" y1="15" x2="18" y2="15" />
        <line x1="15" y1="12" x2="15" y2="18" />
      </svg>
      )

const RecordIcon = () => (
      <svg width="36" height="36" viewBox="0 0 36 36" fill="currentColor" aria-hidden="true">
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M18 1a17 17 0 1 0 0 34 17 17 0 0 0 0-34Zm0 12.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Z"
        />
      </svg>
)

function formatRecordingDuration(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function RecordButton({
  name,
  isMix = false,
  isPlaying,
  onEnsurePlaying,
}: {
  name: string;
  isMix?: boolean;
  isPlaying: boolean;
  onEnsurePlaying: () => void | Promise<void>;
}) {
  const { dispatch } = useAppState();
  const [recState, setRecState] = useState(() => audioRecorder.getState());

  useEffect(() => {
    const unsubState = audioRecorder.subscribe(setRecState);
    const unsubSaved = audioRecorder.onSaved((result) => {
      dispatch({
        type: 'SET_TOAST',
        payload: `Saved ${result.filename} (${formatRecordingDuration(result.durationSec)})`,
      });
    });
    return () => {
      unsubState();
      unsubSaved();
    };
  }, [dispatch]);

  const handleClick = async () => {
    if (recState.isRecording) {
      await audioRecorder.stop();
      return;
    }
    await audioManager.initialize();
    if (!isPlaying) {
      await onEnsurePlaying();
    }
    const started = await audioRecorder.start(audioManager.getMasterTap(), name, {
      autoStopOnMixEnd: isMix,
    });
    if (!started) {
      dispatch({ type: 'SET_TOAST', payload: 'Could not start recording.' });
    }
  };

  const tooltip = recState.isRecording
    ? `Stop & save WAV (${formatRecordingDuration(recState.elapsedSec)})`
    : 'Record WAV';

  return (
    <div className="record-btn-wrap">
      <button
        type="button"
        className={`record-btn ${recState.isRecording ? 'recording' : ''}`}
        data-tooltip={tooltip}
        onClick={handleClick}
        aria-label={tooltip}
        aria-pressed={recState.isRecording}
      >
        <RecordIcon />
      </button>
      {recState.isRecording && (
        <span className="record-elapsed" aria-live="polite">
          {formatRecordingDuration(recState.elapsedSec)}
        </span>
      )}
    </div>
  );
}

const ExportIcon = () => (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 4v12" />
        <path d="M16 8l-4-4-4 4" />
        <path d="M4 16v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
      </svg>
      )

const EmbedIcon = () => (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="16 18 22 12 16 6" />
        <polyline points="8 6 2 12 8 18" />
      </svg>
      )

const UngroupIcon = () => (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      </svg>
      )

const CollapseAllIcon = () => (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="7 4 12 9 17 4" />
        <polyline points="7 20 12 15 17 20" />
      </svg>
      )

const ExpandAllIcon = () => (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="7 9 12 4 17 9" />
        <polyline points="7 15 12 20 17 15" />
      </svg>
      )

const SOURCE_PANEL_KEY_MAP: Record<SoundState['sourceType'], string> = {
  noise: 'NOISE',
  tone: 'SYNTH',
  fm: 'FM_SYNTH',
  metal: 'METAL',
  pluck: 'PLUCK',
  kick: 'KICK',
  gong: 'GONG',
};

const ALL_TOP_LEVEL_PANEL_KEYS = [
  'TYPE',
  'NOISE',
  'SYNTH',
  'FM_SYNTH',
  'METAL',
  'PLUCK',
  'KICK',
  'GONG',
  'SEQUENCER',
  'TONES',
  'ENVELOPE',
  'VOLUME',
  'PAN',
  'FILTER',
  'EFFECTS',
  'DELAY',
  'PITCH',
  'MIXES',
];

function getVisibleSoundPanelKeys(sourceType: SoundState['sourceType']): string[] {
  const keys = ['TYPE', SOURCE_PANEL_KEY_MAP[sourceType], 'SEQUENCER'];
  if (sourceType !== 'noise') keys.push('TONES');
  if (sourceType !== 'pluck') keys.push('ENVELOPE');
  keys.push('VOLUME', 'PAN', 'FILTER', 'EFFECTS', 'DELAY', 'PITCH', 'MIXES');
  return keys;
}

function CollapsibleControls({ isOpen, inGap = false, children }: { isOpen: boolean; inGap?: boolean; children: React.ReactNode }) {
  const [allowOverflow, setAllowOverflow] = useState(isOpen);

  useEffect(() => {
    if (!isOpen) {
      setAllowOverflow(false);
      return;
    }
    const timer = setTimeout(() => setAllowOverflow(true), 260);
    return () => clearTimeout(timer);
  }, [isOpen]);

  return (
    <div
      className={`collapsible-controls ${isOpen ? 'open' : ''} ${inGap ? 'in-gap' : ''}`.trim()}
      aria-hidden={!isOpen}
    >
      <div
        className="collapsible-controls-inner"
        style={allowOverflow ? { overflow: 'visible' } : undefined}
      >
        {children}
      </div>
    </div>
  );
}

const ArpPatternIcon = ({ pattern }: { pattern: ArpPattern }) => (
  <svg width="20" height="14" viewBox="0 0 20 14" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {pattern === 'up-down' && (
      <>
        <polyline points="2,11 10,3 18,11" />
        <polyline points="14.5,11 18,11 18,7.5" />
      </>
    )}
    {pattern === 'down-up' && (
      <>
        <polyline points="2,3 10,11 18,3" />
        <polyline points="14.5,3 18,3 18,6.5" />
      </>
    )}
    {pattern === 'up' && (
      <>
        <line x1="4" y1="11" x2="16" y2="3" />
        <polyline points="12,3 16,3 16,7" />
      </>
    )}
    {pattern === 'down' && (
      <>
        <line x1="4" y1="3" x2="16" y2="11" />
        <polyline points="12,11 16,11 16,7" />
      </>
    )}
  </svg>
);

const ARP_PATTERN_OPTIONS: { value: ArpPattern; label: string }[] = [
  { value: 'up-down', label: 'Up-down' },
  { value: 'down-up', label: 'Down-up' },
  { value: 'up', label: 'Up' },
  { value: 'down', label: 'Down' },
];

      const ChevronRightIcon = ({isExpanded}: {isExpanded ?: boolean}) => (
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform 0.2s ease' }}>
        <polyline points="9 18 15 12 9 6"></polyline>
      </svg>
      )

      const myKeys = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B'];

      function SoundPanel({
        sound,
        isDragging,
        dropPosition,
        isGroupTarget,
        onDragStart,
        onDragOver,
        onDrop,
        onDragEnd
      }: {
        sound: SoundState;
        index?: number;
        isDragging: boolean;
        dropPosition: 'above' | 'below' | null;
        isGroupTarget?: boolean;
        onDragStart: (e: React.DragEvent) => void;
        onDragOver: (e: React.DragEvent) => void;
        onDrop: (e: React.DragEvent) => void;
        onDragEnd: (e: React.DragEvent) => void;
      }) {
  const {state, dispatch} = useAppState();
      const isExpanded = state.expandedId === sound.id;

      const [chordInput, setChordInput] = useState('');
      const [selectedStep, setSelectedStep] = useState(0);
      const [playingState, setPlayingState] = useState<{ step: number | null; notes: string[] }>(() => audioManager.getPlayingStep(sound.id));

      const hasAnyStepRatio = Array.isArray(sound.stepRatios)
        && sound.stepRatios.some(r => typeof r === 'number' && r > 0);
      const isStepEnabled = (step: number) =>
        hasAnyStepRatio
          ? typeof sound.stepRatios?.[step] === 'number' && (sound.stepRatios[step] as number) > 0
          : step === 0;

      useEffect(() => {
        if (!isStepEnabled(selectedStep)) {
          const firstEnabled = [0, 1, 2, 3, 4, 5, 6, 7].find(isStepEnabled) ?? 0;
          setSelectedStep(firstEnabled);
        }
      }, [sound.stepRatios, selectedStep]);

      useEffect(() => {
        return audioManager.subscribeStep(sound.id, (step, notes) => {
          setPlayingState({ step, notes });
        });
      }, [sound.id]);

      const [collapsedPanels, setCollapsedPanels] = useState<Record<string, boolean>>({
        'SEQUENCER': false,
        'ENVELOPE': false,
        'VOLUME_LFO': true,
        'PAN_LFO': true,
        'FILTER_LFO': true,
        'PITCH': false
  });

  const togglePanel = (panelName: string) => {
          setCollapsedPanels(prev => ({ ...prev, [panelName]: !prev[panelName] }));
  };

  const visiblePanelKeys = getVisibleSoundPanelKeys(sound.sourceType);
  const expandedPanelCount = visiblePanelKeys.filter(key => !collapsedPanels[key]).length;
  const shouldCollapseAll = expandedPanelCount >= visiblePanelKeys.length / 2;

  const toggleAllPanels = () => {
    setCollapsedPanels(prev => {
      const next = { ...prev };
      for (const key of ALL_TOP_LEVEL_PANEL_KEYS) {
        next[key] = shouldCollapseAll;
      }
      return next;
    });
  };

        const noiseColors: NoiseColor[] = ['white', 'pink', 'blue', 'brown', 'green', 'purple'];

        const update = (updates: Partial<SoundState>) => dispatch({type: 'UPDATE_SOUND', payload: {id: sound.id, updates } });
  const onDelete = () => dispatch({type: 'DELETE_SOUND', payload: sound.id });
  const onToggleExpand = () => dispatch({type: 'TOGGLE_EXPAND', payload: sound.id });

  // Update input text when external notes sequence changes (bi-directional sync)
  useEffect(() => {
    const currentConfig = sound.stepConfigs ? sound.stepConfigs[selectedStep] : null;
    const normalizedNotes = currentConfig ? normalizeStepNotes(currentConfig) : [];
    const pitchClasses = Array.from(new Set(normalizedNotes.map(n => parseStepNote(n, currentConfig?.octave ?? 3).pitchClass)));

    if (sound.sourceType === 'tone' && pitchClasses.length > 0) {
      const detected = Chord.detect(pitchClasses);
      if (detected.length > 0) {
        // Tonal returns multiple options, pick the primary one
        setChordInput(detected[0]);
      } else {
        setChordInput('');
      }
    } else {
      setChordInput('');
    }
  }, [sound.stepConfigs, selectedStep, sound.sourceType]);

  const handleChordCommit = () => {
    if (!chordInput.trim() || !sound.stepConfigs) return;

    const currentConfig = sound.stepConfigs[selectedStep];
    const currentOctave = currentConfig?.octave ?? 3;

    const updateStepNotes = (newNotes: string[]) => {
      const newConfigs = [...sound.stepConfigs];
      newConfigs[selectedStep] = { ...newConfigs[selectedStep], activeNotes: newNotes };
      update({ stepConfigs: newConfigs });
    }

    // Parse the input via Tonal
    const c = Chord.get(chordInput);
    if (!c.empty) {
      // Valid chord, map tonal's potentially weird accidentals (like F##) back to our explicit key array
      const mappedNotes = c.notes.map(n => {
        const pc = Note.pitchClass(n);
        const midi = Note.midi(pc + '4')! % 12;
        return `${myKeys[midi]}${currentOctave}`;
      });
      // De-duplicate in case of weird mappings
      const uniqueNotes = Array.from(new Set(mappedNotes));
      updateStepNotes(uniqueNotes);
    } else {
      // Invalid chord text, revert to whatever the active notes currently yield
      const normalizedNotes = normalizeStepNotes(currentConfig);
      const pitchClasses = Array.from(new Set(normalizedNotes.map(n => parseStepNote(n, currentOctave).pitchClass)));
      const detected = Chord.detect(pitchClasses);
      setChordInput(detected.length > 0 ? detected[0] : '');
    }
  };

          // --- Filter Logarithmic Slider Math ---
          const filterMinFreq = 10;
          const filterMaxFreq = sound.sourceType === 'noise' ? 10000 : ((sound.octave ?? 3) * 500) + 1000;
          const filterMinLog = Math.log10(filterMinFreq);
          const filterMaxLog = Math.log10(filterMaxFreq);
          const filterClampedFreq = Math.max(filterMinFreq, Math.min(sound.autoFilterBaseFreq || 8000, filterMaxFreq));

          // Calculate value (0-100) for the input slider
          const filterSliderVal = ((Math.log10(filterClampedFreq) - filterMinLog) / (filterMaxLog - filterMinLog)) * 100;

          const handleFilterBaseFreqChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const sliderPercent = parseFloat(e.target.value) / 100;
            const newLog = filterMinLog + (sliderPercent * (filterMaxLog - filterMinLog));
            const newFreq = Math.pow(10, newLog);
            update({autoFilterBaseFreq: newFreq });
  };

            const isTrackPlaying = state.isPlaying && state.playbackMode === 'track';
            const group = sound.groupId ? state.soundGroups?.find(g => g.id === sound.groupId) : undefined;
            const currentTrack = state.savedTracks.find(t => t.id === state.currentTrackId) || state.communityTracks.find(t => t.id === state.currentTrackId);
            const isTrackGroupActive = !currentTrack?.groupPlayMode || currentTrack.groupPlayMode === 'all' || state.activeTrackGroupId === sound.groupId;
            const isGroupActiveSound = !group || group.playMode === 'all' || state.activeGroupSoundIds?.[sound.groupId!] === sound.id;
            const isStandby = Boolean(group && isTrackPlaying && !group.isMuted && !sound.isMuted && (!isTrackGroupActive || !isGroupActiveSound));
            const isSoundAudible = isTrackPlaying && !sound.isMuted && !isStandby;
            const activePlayingStep = isSoundAudible ? playingState.step : null;
            const activePlayingNotes = isSoundAudible ? playingState.notes : [];

            const [previewingNotes, setPreviewingNotes] = useState<string[]>([]);
            const keyHoldRef = useRef<Map<number, {
              note: string;
              noteWithOctave: string;
              timer: ReturnType<typeof setTimeout> | null;
              isHolding: boolean;
              startX: number;
              startY: number;
            }>>(new Map());
            const suppressClickNoteRef = useRef<{ note: string; timer: ReturnType<typeof setTimeout> } | null>(null);

            const endKeyHold = (pointerId: number) => {
              const entry = keyHoldRef.current.get(pointerId);
              if (!entry) return;
              keyHoldRef.current.delete(pointerId);
              if (entry.timer !== null) {
                clearTimeout(entry.timer);
              }
              if (entry.isHolding) {
                audioManager.previewNoteStop(sound.id, entry.noteWithOctave);
                const stillHoldingSameNote = Array.from(keyHoldRef.current.values()).some(
                  other => other.isHolding && other.note === entry.note
                );
                if (!stillHoldingSameNote) {
                  setPreviewingNotes(prev => prev.filter(n => n !== entry.note));
                }
                if (suppressClickNoteRef.current) {
                  clearTimeout(suppressClickNoteRef.current.timer);
                }
                const timer = setTimeout(() => {
                  if (suppressClickNoteRef.current?.timer === timer) {
                    suppressClickNoteRef.current = null;
                  }
                }, 150);
                suppressClickNoteRef.current = { note: entry.note, timer };
              }
            };

            useEffect(() => {
              const handleWindowPointerEnd = (e: PointerEvent) => {
                if (keyHoldRef.current.has(e.pointerId)) {
                  endKeyHold(e.pointerId);
                }
              };
              window.addEventListener('pointerup', handleWindowPointerEnd);
              window.addEventListener('pointercancel', handleWindowPointerEnd);
              return () => {
                window.removeEventListener('pointerup', handleWindowPointerEnd);
                window.removeEventListener('pointercancel', handleWindowPointerEnd);
                for (const entry of keyHoldRef.current.values()) {
                  if (entry.timer !== null) clearTimeout(entry.timer);
                  if (entry.isHolding) {
                    audioManager.previewNoteStop(sound.id, entry.noteWithOctave);
                  }
                }
                keyHoldRef.current.clear();
                if (suppressClickNoteRef.current) {
                  clearTimeout(suppressClickNoteRef.current.timer);
                  suppressClickNoteRef.current = null;
                }
                setPreviewingNotes([]);
              };
            }, [sound.id]);

            const handleKeyPointerDown = (e: React.PointerEvent<HTMLButtonElement>, note: string) => {
              if (e.pointerType === 'mouse' && e.button !== 0) return;
              // Unlock AudioContext synchronously inside the user gesture (important for iOS Safari)
              void audioManager.initialize();

              // Clean up any stale hold for this pointerId
              if (keyHoldRef.current.has(e.pointerId)) {
                endKeyHold(e.pointerId);
              }

              const octave = sound.stepConfigs?.[selectedStep]?.octave ?? 3;
              const noteWithOctave = `${note}${octave}`;
              const entry = {
                note,
                noteWithOctave,
                timer: null as ReturnType<typeof setTimeout> | null,
                isHolding: false,
                startX: e.clientX,
                startY: e.clientY
              };
              entry.timer = setTimeout(() => {
                entry.timer = null;
                entry.isHolding = true;
                setPreviewingNotes(prev => (prev.includes(note) ? prev : [...prev, note]));
                void audioManager.previewNoteStart(sound, noteWithOctave, currentTrack);
              }, 180);
              keyHoldRef.current.set(e.pointerId, entry);
            };

            const handleKeyPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
              const entry = keyHoldRef.current.get(e.pointerId);
              if (entry && !entry.isHolding && entry.timer !== null) {
                if (Math.hypot(e.clientX - entry.startX, e.clientY - entry.startY) > 10) {
                  clearTimeout(entry.timer);
                  keyHoldRef.current.delete(e.pointerId);
                }
              }
            };

            const handleKeyClick = (note: string) => {
              if (suppressClickNoteRef.current?.note === note) {
                clearTimeout(suppressClickNoteRef.current.timer);
                suppressClickNoteRef.current = null;
                return;
              }
              if (!sound.stepConfigs) return;
              const currentConfig = sound.stepConfigs[selectedStep];
              const octave = currentConfig?.octave ?? 3;
              const noteWithOctave = `${note}${octave}`;
              const notes = normalizeStepNotes(currentConfig);
              const newNotes = notes.includes(noteWithOctave)
                ? notes.filter(n => n !== noteWithOctave)
                : [...notes, noteWithOctave];
              const newConfigs = [...sound.stepConfigs];
              newConfigs[selectedStep] = { ...currentConfig, activeNotes: newNotes };
              update({ stepConfigs: newConfigs });
            };

            const handleOctaveChange = (nextOctave: number) => {
              if (!sound.stepConfigs) return;
              const currentConfig = sound.stepConfigs[selectedStep];
              const newConfigs = [...sound.stepConfigs];
              newConfigs[selectedStep] = {
                ...currentConfig,
                activeNotes: normalizeStepNotes(currentConfig),
                octave: nextOctave
              };
              update({ stepConfigs: newConfigs });
            };

            const handleStepTranspose = (deltaOctaves: number) => {
              if (!sound.stepConfigs) return;
              const currentConfig = sound.stepConfigs[selectedStep];
              const transposed = transposeStepNotes(currentConfig, deltaOctaves);
              if (!transposed) return;
              const currentOctave = currentConfig?.octave ?? 3;
              const nextOctave = Math.max(MIN_OCTAVE, Math.min(MAX_OCTAVE, currentOctave + deltaOctaves));
              const newConfigs = [...sound.stepConfigs];
              newConfigs[selectedStep] = {
                ...currentConfig,
                activeNotes: transposed,
                octave: nextOctave
              };
              update({ stepConfigs: newConfigs });
            };

            const [canDrag, setCanDrag] = useState(false);

            return (
            <div
              className={`noise-panel ${isExpanded ? 'expanded' : 'collapsed'} ${dropPosition ? `drop-indicator-${dropPosition}` : ''} ${isGroupTarget ? 'drop-group-target' : ''}`.trim()}
              draggable={canDrag}
              onMouseDown={(e) => {
                const target = e.target as HTMLElement;
                if (target.closest('input, button, textarea, select, .slider-wrapper, .noise-controls, .chord-input, .step-sequencer-control')) {
                  setCanDrag(false);
                  e.currentTarget.setAttribute('draggable', 'false');
                } else {
                  setCanDrag(true);
                  e.currentTarget.setAttribute('draggable', 'true');
                }
              }}
              onDragStart={onDragStart}
              onDragOver={onDragOver}
              onDrop={onDrop}
              onDragEnd={(e) => {
                setCanDrag(false);
                onDragEnd(e);
              }}
              style={{ opacity: isDragging ? 0.5 : 1 }}
            >
              {isGroupTarget && (
                <div className="group-hover-tooltip" aria-hidden="true">
                  Group these sounds
                </div>
              )}
              <div className="noise-header">
                <button className="icon-btn expand-btn" onClick={onToggleExpand} aria-label="Toggle Panel">
                  <ChevronRightIcon isExpanded={isExpanded} />
                </button>
                <input
                  type="text"
                  className="noise-name-input"
                  value={sound.name}
                  onChange={(e) => update({ name: e.target.value })}
                  aria-label="Sound Name"
                />
                <div className="noise-header-right">
                  <div className="noise-header-actions desktop-actions">
                    {isExpanded && (
                      <button
                        className="icon-btn"
                        data-tooltip={shouldCollapseAll ? 'Collapse all' : 'Expand all'}
                        onClick={toggleAllPanels}
                        aria-label={shouldCollapseAll ? 'Collapse all panels' : 'Expand all panels'}
                      >
                        {shouldCollapseAll ? <CollapseAllIcon /> : <ExpandAllIcon />}
                      </button>
                    )}
                    <button className="icon-btn" data-tooltip="Duplicate" onClick={() => dispatch({ type: 'DUPLICATE_SOUND', payload: sound.id })} aria-label="Duplicate Sound">
                      <DuplicateIcon />
                    </button>
                    <button className="icon-btn delete-btn" data-tooltip="Remove" onClick={onDelete} aria-label="Delete Sound">
                      <TrashIcon />
                    </button>
                  </div>
                  <MobileActionMenu
                    title={sound.name || 'Sound'}
                    ariaLabel="Sound actions"
                    items={[
                      ...(isExpanded
                        ? [{
                            label: shouldCollapseAll ? 'Collapse all panels' : 'Expand all panels',
                            icon: shouldCollapseAll ? <CollapseAllIcon /> : <ExpandAllIcon />,
                            onClick: toggleAllPanels,
                          }]
                        : []),
                      {
                        label: 'Duplicate sound',
                        icon: <DuplicateIcon />,
                        onClick: () => dispatch({ type: 'DUPLICATE_SOUND', payload: sound.id }),
                      },
                      {
                        label: 'Remove sound',
                        icon: <TrashIcon />,
                        onClick: onDelete,
                        destructive: true,
                      },
                    ]}
                  />
                  <button
                    className={`mute-toggle-btn ${sound.isMuted ? '' : (isStandby ? 'standby' : 'active')}`}
                    onClick={() => update({ isMuted: !sound.isMuted })}
                    aria-label={sound.isMuted ? "Unmute Sound" : (isStandby ? "Mute Sound (Standby)" : "Mute Sound")}
                  />
                </div>
              </div>

              {isExpanded && (
                <div className="noise-controls">

                  <section className={`panel-group ${collapsedPanels['TYPE'] ? 'collapsed' : ''}`}>
                    <h2 className="panel-title" onClick={() => togglePanel('TYPE')}>TYPE</h2>
                    {!collapsedPanels['TYPE'] && (
                      <div className="colour-picker-grid" role="group" aria-label="Select Source Type">
                        <button
                          className={`color-btn ${sound.sourceType === 'noise' ? 'active' : ''}`}
                          onClick={() => update({ sourceType: 'noise' })}
                        >
                          Noise
                        </button>
                        <button
                          className={`color-btn ${sound.sourceType === 'tone' ? 'active' : ''}`}
                          onClick={() => update({ sourceType: 'tone' })}
                        >
                          Synth
                        </button>
                        <button
                          className={`color-btn ${sound.sourceType === 'fm' ? 'active' : ''}`}
                          onClick={() => update({ sourceType: 'fm' })}
                        >
                          FM<span className="hide-on-mobile"> Synth</span>
                        </button>
                        <button
                          className={`color-btn ${sound.sourceType === 'metal' ? 'active' : ''}`}
                          onClick={() => update({ sourceType: 'metal' })}
                        >
                          Metal
                        </button>
                        <button
                          className={`color-btn ${sound.sourceType === 'pluck' ? 'active' : ''}`}
                          onClick={() => update({ sourceType: 'pluck' })}
                        >
                          Pluck
                        </button>
                        <button
                          className={`color-btn ${sound.sourceType === 'kick' ? 'active' : ''}`}
                          onClick={() => update({ sourceType: 'kick' })}
                        >
                          Kick
                        </button>
                        <button
                          className={`color-btn ${sound.sourceType === 'gong' ? 'active' : ''}`}
                          onClick={() => update({ sourceType: 'gong' })}
                        >
                          Gong
                        </button>
                      </div>
                    )}
                  </section>

                  {sound.sourceType === 'noise' && (
                    <section className={`panel-group ${collapsedPanels['NOISE'] ? 'collapsed' : ''}`}>
                      <h2 className="panel-title" onClick={() => togglePanel('NOISE')}>NOISE</h2>
                      {!collapsedPanels['NOISE'] && (
                        <div className="colour-picker-grid" role="group" aria-label="Select noise color">
                          {noiseColors.map(c => (
                            <button
                              key={c}
                              className={`color-btn ${sound.noiseColor === c ? 'active' : ''}`}
                              onClick={() => update({ noiseColor: c })}
                              aria-pressed={sound.noiseColor === c}
                              aria-label={c}
                            >
                              {c.charAt(0).toUpperCase() + c.slice(1)}
                            </button>
                          ))}
                        </div>
                      )}
                    </section>
                  )}

                  {sound.sourceType === 'tone' && (
                    <section className={`panel-group ${collapsedPanels['SYNTH'] ? 'collapsed' : ''}`}>
                      <h2 className="panel-title" onClick={() => togglePanel('SYNTH')}>SYNTH</h2>
                      {!collapsedPanels['SYNTH'] && (
                        <div className="colour-picker-grid synth-picker-grid" role="group" aria-label="Select oscillator type">
                          {['sine', 'square', 'sawtooth', 'triangle', 'pulse', 'fatsine', 'fatsquare', 'fatsawtooth', 'fattriangle'].map(osc => (
                            <button
                              key={osc}
                              className={`color-btn ${sound.oscillatorType === osc ? 'active' : ''}`}
                              onClick={() => update({ oscillatorType: osc as OscillatorType })}
                              aria-pressed={sound.oscillatorType === osc}
                            >
                              {osc === 'fatsine' ? 'Fat Sine' : osc === 'fatsquare' ? <>Fat Sq<span className="hide-on-mobile">uare</span></> : osc === 'fatsawtooth' ? 'Fat Saw' : osc === 'fattriangle' ? 'Fat Tri' : osc.charAt(0).toUpperCase() + osc.slice(1)}
                            </button>
                          ))}
                        </div>
                      )}
                    </section>
                  )}

                  {sound.sourceType === 'fm' && (
                    <section className={`panel-group ${collapsedPanels['FM_SYNTH'] ? 'collapsed' : ''}`}>
                      <h2 className="panel-title" onClick={() => togglePanel('FM_SYNTH')}>FM SYNTH</h2>
                      {!collapsedPanels['FM_SYNTH'] && (
                        <>
                          <div className="control-row">
                            <ControlLabel help="FM_SYNTH.Ratio / Harm">Ratio<span className="hide-on-mobile"> / Harm</span></ControlLabel>
                            <Slider
                              min="0.1" max="10" step="0.1"
                              value={sound.fmHarmonicity ?? 1}
                              onChange={(e) => update({ fmHarmonicity: parseFloat(e.target.value) })}
                              displayValue={formatRatioDisplay(sound.fmHarmonicity ?? 1)}
                              formatValue={formatRatioDisplay}
                            />
                          </div>
                          <div className="control-row">
                            <ControlLabel help="FM_SYNTH.Index">Index</ControlLabel>
                            <Slider
                              min="0" max="100" step="1"
                              value={sound.fmModulationIndex ?? 10}
                              onChange={(e) => update({ fmModulationIndex: parseFloat(e.target.value) })}
                              displayValue={sound.fmModulationIndex ?? 10}
                            />
                          </div>
                        </>
                      )}
                    </section>
                  )}

                  {sound.sourceType === 'metal' && (
                    <section className={`panel-group ${collapsedPanels['METAL'] ? 'collapsed' : ''}`}>
                      <h2 className="panel-title" onClick={() => togglePanel('METAL')}>METAL</h2>
                      {!collapsedPanels['METAL'] && (
                        <>
                          <div className="control-row">
                            <ControlLabel help="METAL.Harmonicity">Harmonicity</ControlLabel>
                            <Slider
                              min="0.1" max="20" step="0.1"
                              value={sound.metalHarmonicity ?? 5.1}
                              onChange={(e) => update({ metalHarmonicity: parseFloat(e.target.value) })}
                              displayValue={formatRatioDisplay(sound.metalHarmonicity ?? 5.1)}
                              formatValue={formatRatioDisplay}
                            />
                          </div>
                          <div className="control-row">
                            <ControlLabel help="METAL.Resonance">Resonance</ControlLabel>
                            <Slider
                              min="100" max="8000" step="100"
                              value={sound.metalResonance ?? 4000}
                              onChange={(e) => update({ metalResonance: parseFloat(e.target.value) })}
                              displayValue={formatFreqDisplay(sound.metalResonance ?? 4000)}
                              formatValue={formatFreqDisplay}
                            />
                          </div>
                        </>
                      )}
                    </section>
                  )}

                  {sound.sourceType === 'pluck' && (
                    <section className={`panel-group ${collapsedPanels['PLUCK'] ? 'collapsed' : ''}`}>
                      <h2 className="panel-title" onClick={() => togglePanel('PLUCK')}>PLUCK</h2>
                      {!collapsedPanels['PLUCK'] && (
                        <>
                          <div className="control-row">
                            <ControlLabel help="PLUCK.Attack">Attack</ControlLabel>
                            <Slider
                              min="0.01" max="0.5" step="0.01"
                              value={sound.pluckAttackNoise ?? 0.1}
                              onChange={(e) => update({ pluckAttackNoise: parseFloat(e.target.value) })}
                              displayValue={formatSecondsDisplay(sound.pluckAttackNoise ?? 0.1)}
                              formatValue={formatSecondsDisplay}
                            />
                          </div>
                          <div className="control-row">
                            <ControlLabel help="PLUCK.Resonance">Resonance</ControlLabel>
                            <Slider
                              min="0" max="0.99" step="0.01"
                              value={sound.pluckResonance ?? 0.7}
                              onChange={(e) => update({ pluckResonance: parseFloat(e.target.value) })}
                              displayValue={formatPercentDisplay(sound.pluckResonance ?? 0.7)}
                              formatValue={formatPercentDisplay}
                            />
                          </div>
                          <div className="control-row">
                            <ControlLabel help="PLUCK.Dampen">Dampen</ControlLabel>
                            <Slider
                              min="100" max="8000" step="100"
                              value={sound.pluckDampening ?? 4000}
                              onChange={(e) => update({ pluckDampening: parseFloat(e.target.value) })}
                              displayValue={formatFreqDisplay(sound.pluckDampening ?? 4000)}
                              formatValue={formatFreqDisplay}
                            />
                          </div>
                        </>
                      )}
                    </section>
                  )}

                  {sound.sourceType === 'kick' && (
                    <section className={`panel-group ${collapsedPanels['KICK'] ? 'collapsed' : ''}`}>
                      <h2 className="panel-title" onClick={() => togglePanel('KICK')}>KICK</h2>
                      {!collapsedPanels['KICK'] && (
                        <>
                          <div className="control-row">
                            <ControlLabel help="KICK.Pitch Decay">Pitch Decay</ControlLabel>
                            <Slider
                              min="0.01" max="0.5" step="0.01"
                              value={sound.kickPitchDecay ?? 0.05}
                              onChange={(e) => update({ kickPitchDecay: parseFloat(e.target.value) })}
                              displayValue={formatSecondsDisplay(sound.kickPitchDecay ?? 0.05)}
                              formatValue={formatSecondsDisplay}
                            />
                          </div>
                          <div className="control-row">
                            <ControlLabel help="KICK.Octaves">Octaves</ControlLabel>
                            <Slider
                              min="0.1" max="10" step="0.1"
                              value={sound.kickOctaves ?? 10}
                              onChange={(e) => update({ kickOctaves: parseFloat(e.target.value) })}
                              displayValue={formatOctavesDisplay(sound.kickOctaves ?? 10)}
                              formatValue={formatOctavesDisplay}
                            />
                          </div>
                        </>
                      )}
                    </section>
                  )}

                  {sound.sourceType === 'gong' && (
                    <section className={`panel-group ${collapsedPanels['GONG'] ? 'collapsed' : ''}`}>
                      <h2 className="panel-title" onClick={() => togglePanel('GONG')}>GONG</h2>
                      {!collapsedPanels['GONG'] && (
                        <>
                          <div className="control-row">
                            <ControlLabel help="GONG.Mode">Mode</ControlLabel>
                            <div className="segmented-control" style={{ marginTop: 0 }} role="group" aria-label="Gong play mode">
                              <button
                                className={`segment-btn ${(sound.gongMode ?? 'tap') === 'tap' ? 'active' : ''}`}
                                onClick={() => update({ gongMode: 'tap' })}
                              >
                                Tap
                              </button>
                              <button
                                className={`segment-btn ${sound.gongMode === 'brush' ? 'active' : ''}`}
                                onClick={() => update({ gongMode: 'brush' })}
                              >
                                Brush
                              </button>
                            </div>
                          </div>
                          <div className="control-row">
                            <ControlLabel help="GONG.Brightness">Brightness</ControlLabel>
                            <Slider
                              min="0" max="1" step="0.01"
                              value={sound.gongBrightness ?? 0.45}
                              onChange={(e) => update({ gongBrightness: parseFloat(e.target.value) })}
                              displayValue={formatPercentDisplay(sound.gongBrightness ?? 0.45)}
                              formatValue={formatPercentDisplay}
                            />
                          </div>
                        </>
                      )}
                    </section>
                  )}

                  <section className={`panel-group ${collapsedPanels['SEQUENCER'] ? 'collapsed' : ''}`}>
                    <h2 className="panel-title" onClick={() => togglePanel('SEQUENCER')}>SEQUENCER</h2>
                    {!collapsedPanels['SEQUENCER'] && sound.stepConfigs && sound.stepRatios && (
                      <>
                        <div className="control-row sequencer-ratios-row">
                          <ControlLabel help="SEQUENCER.Ratios">Ratios</ControlLabel>
                          <div className="ratios-container">
                            {[0, 1, 2, 3, 4, 5, 6, 7].map(step => (
                              <div key={step} className="ratio-input-wrapper">
                                <span
                                  className={`step-playing-dot ${activePlayingStep === step ? 'active' : ''}`}
                                  aria-hidden="true"
                                />
                                <input
                                  type="text"
                                  className="ratio-input"
                                  value={sound.stepRatios[step] === null ? '' : sound.stepRatios[step]}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    const newRatios = [...sound.stepRatios];
                                    if (val === '') {
                                      newRatios[step] = null;
                                    } else if (val === '-') {
                                      newRatios[step] = '-';
                                    } else {
                                      const num = parseInt(val, 10);
                                      if (!isNaN(num) && num >= 0) {
                                        newRatios[step] = num;
                                      }
                                    }
                                    update({ stepRatios: newRatios });
                                  }}
                                />
                              </div>
                            ))}
                          </div>
                        </div>
                        <div className="control-row">
                          <ControlLabel help="SEQUENCER.Length">Length</ControlLabel>
                          <RateSlider value={sound.seqLengthRate} onChange={v => update({ seqLengthRate: v })} aria-label="Sequence Length" />
                        </div>
                        <div className="control-row">
                          <ControlLabel help="SEQUENCER.Jitter">Jitter</ControlLabel>
                          <Slider
                            min="0"
                            max="1"
                            step="0.01"
                            value={sound.slack || 0}
                            onChange={e => update({ slack: parseFloat(e.target.value) })}
                            aria-label="Sequencer Timing"
                            displayValue={formatPercentDisplay(sound.slack || 0)}
                            formatValue={formatPercentDisplay}
                          />
                        </div>
                        <div className="control-row">
                          <ControlLabel help="SEQUENCER.Chance">Chance</ControlLabel>
                          <Slider
                            min="0"
                            max="1"
                            step="0.01"
                            value={sound.chance ?? 1}
                            onChange={e => update({ chance: parseFloat(e.target.value) })}
                            aria-label="Note Chance"
                            displayValue={formatPercentDisplay(sound.chance ?? 1)}
                            formatValue={formatPercentDisplay}
                          />
                        </div>
                        <div className="control-row">
                          <ControlLabel help="SEQUENCER.Dynamics">Dynamics</ControlLabel>
                          <Slider
                            min="0"
                            max="1"
                            step="0.01"
                            value={sound.dynamics ?? 0}
                            onChange={e => update({ dynamics: parseFloat(e.target.value) })}
                            aria-label="Note Dynamics"
                            displayValue={formatPercentDisplay(sound.dynamics ?? 0)}
                            formatValue={formatPercentDisplay}
                          />
                        </div>
                        {sound.sourceType !== 'noise' && (
                          <>
                            <div className="control-row">
                              <ControlLabel help="SEQUENCER.Play">Play</ControlLabel>
                              <div className="segmented-control" style={{ marginTop: 0 }}>
                                <button
                                  className={`segment-btn ${sound.playMode !== 'random' && sound.playMode !== 'arp' ? 'active' : ''}`}
                                  onClick={() => update({ playMode: 'chord' })}
                                >
                                  All
                                </button>
                                <button
                                  className={`segment-btn ${sound.playMode === 'random' ? 'active' : ''}`}
                                  onClick={() => update({ playMode: 'random' })}
                                >
                                  Random
                                </button>
                                <button
                                  className={`segment-btn ${sound.playMode === 'arp' ? 'active' : ''}`}
                                  onClick={() => update({ playMode: 'arp' })}
                                >
                                  Arp
                                </button>
                              </div>
                            </div>
                            <CollapsibleControls isOpen={sound.playMode === 'arp'}>
                              <div className="control-row">
                                <ControlLabel help="SEQUENCER.Pattern">Pattern</ControlLabel>
                                <div className="segmented-control arp-pattern-control" style={{ marginTop: 0 }}>
                                  {ARP_PATTERN_OPTIONS.map(opt => (
                                    <button
                                      key={opt.value}
                                      className={`segment-btn ${(sound.arpPattern ?? 'up-down') === opt.value ? 'active' : ''}`}
                                      onClick={() => update({ arpPattern: opt.value })}
                                      title={opt.label}
                                      aria-label={opt.label}
                                    >
                                      <ArpPatternIcon pattern={opt.value} />
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </CollapsibleControls>
                          </>
                        )}
                      </>
                    )}
                  </section>

                  {sound.sourceType !== 'noise' && (
                    <section className={`panel-group ${collapsedPanels['TONES'] ? 'collapsed' : ''}`}>
                      <h2 className="panel-title" onClick={() => togglePanel('TONES')}>TONES</h2>
                      {!collapsedPanels['TONES'] && (
                        <>
                          <div className="control-row">
                            <ControlLabel help="TONES.Step">Step</ControlLabel>
                            <div className="segmented-control step-sequencer-control" style={{ marginTop: 0 }}>
                              {[0, 1, 2, 3, 4, 5, 6, 7].map(step => {
                                const enabled = isStepEnabled(step);
                                return (
                                  <button
                                    key={step}
                                    className={`segment-btn ${selectedStep === step && enabled ? 'active' : ''}`}
                                    disabled={!enabled}
                                    onClick={() => enabled && setSelectedStep(step)}
                                  >
                                    <span
                                      className={`step-playing-dot ${activePlayingStep === step ? 'active' : ''}`}
                                      aria-hidden="true"
                                    />
                                    {step + 1}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                          {(() => {
                            const currentStepConfig = sound.stepConfigs?.[selectedStep];
                            const currentOctave = currentStepConfig?.octave ?? 3;
                            const normalizedStepNotes = normalizeStepNotes(currentStepConfig);
                            const canTransposeDown = canTransposeStep(currentStepConfig, -1);
                            const canTransposeUp = canTransposeStep(currentStepConfig, 1);
                            return (
                              <>
                                <div className="control-row">
                                  <ControlLabel help="TONES.Transpose">Transpose</ControlLabel>
                                  <div className="segmented-control" style={{ marginTop: 0 }}>
                                    <button
                                      className="segment-btn"
                                      onClick={() => handleStepTranspose(-1)}
                                      disabled={!canTransposeDown}
                                      aria-label="Transpose down one octave"
                                    >
                                      -1 oct
                                    </button>
                                    <button
                                      className="segment-btn"
                                      onClick={() => handleStepTranspose(1)}
                                      disabled={!canTransposeUp}
                                      aria-label="Transpose up one octave"
                                    >
                                      +1 oct
                                    </button>
                                  </div>
                                </div>

                                <div className="control-row">
                                  <ControlLabel help="TONES.Octave">Octave</ControlLabel>
                                  <div className="segmented-control octave-selector-control" style={{ marginTop: 0 }}>
                                    {[1, 2, 3, 4, 5, 6].map(oct => (
                                      <button
                                        key={oct}
                                        className={`segment-btn ${currentOctave === oct ? 'active' : ''}`}
                                        onClick={() => handleOctaveChange(oct)}
                                        aria-pressed={currentOctave === oct}
                                      >
                                        {oct}
                                      </button>
                                    ))}
                                  </div>
                                </div>

                                <div className="control-row">
                                  <ControlLabel help="TONES.Chord">Chord</ControlLabel>
                                  <div className="slider-wrapper">
                                    <input
                                      type="text"
                                      className="chord-input"
                                      value={chordInput}
                                      onChange={(e) => setChordInput(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleChordCommit();
                                      }}
                                      onBlur={handleChordCommit}
                                      style={{ width: '100%', backgroundColor: 'var(--bg-color)' }}
                                      spellCheck={false}
                                      aria-label="Chord Notation"
                                    />
                                  </div>
                                </div>

                                <div className="keyboard-viewport" style={{ marginTop: '21px' }} role="group" aria-label="Select notes">
                                  <div
                                    className="keyboard-track"
                                    style={{ transform: `translateX(-${(currentOctave - MIN_OCTAVE) * 100}%)` }}
                                  >
                                    {[1, 2, 3, 4, 5, 6].map(oct => {
                                      const isCurrentOctave = oct === currentOctave;
                                      return (
                                        <div
                                          key={oct}
                                          className="keyboard-container keyboard-octave"
                                          aria-hidden={!isCurrentOctave}
                                        >
                                          <div className="keyboard-row black-keys">
                                            {['C#', 'Eb', 'F#', 'G#', 'Bb'].map(note => {
                                              const noteWithOctave = `${note}${oct}`;
                                              const isNoteActive = normalizedStepNotes.includes(noteWithOctave);
                                              const isNotePlaying = activePlayingStep === selectedStep && activePlayingNotes.includes(noteWithOctave);
                                              const isNotePreviewing = isCurrentOctave && previewingNotes.includes(note);
                                              const isDormant = isSoundAudible && !isNotePlaying;
                                              return (
                                                <button
                                                  key={note}
                                                  className={`key-btn black-key ${isNoteActive ? 'active' : ''} ${isNoteActive && isDormant ? 'dormant' : ''} ${isNotePreviewing ? 'previewing' : ''}`}
                                                  tabIndex={isCurrentOctave ? 0 : -1}
                                                  onPointerDown={(e) => handleKeyPointerDown(e, note)}
                                                  onPointerMove={handleKeyPointerMove}
                                                  onPointerUp={(e) => endKeyHold(e.pointerId)}
                                                  onPointerCancel={(e) => endKeyHold(e.pointerId)}
                                                  onContextMenu={(e) => e.preventDefault()}
                                                  onClick={() => handleKeyClick(note)}
                                                  aria-pressed={isNoteActive}
                                                  aria-label={noteWithOctave}
                                                />
                                              );
                                            })}
                                          </div>
                                          <div className="keyboard-row white-keys">
                                            {['C', 'D', 'E', 'F', 'G', 'A', 'B'].map(note => {
                                              const noteWithOctave = `${note}${oct}`;
                                              const isNoteActive = normalizedStepNotes.includes(noteWithOctave);
                                              const isNotePlaying = activePlayingStep === selectedStep && activePlayingNotes.includes(noteWithOctave);
                                              const isNotePreviewing = isCurrentOctave && previewingNotes.includes(note);
                                              const isDormant = isSoundAudible && !isNotePlaying;
                                              return (
                                                <button
                                                  key={note}
                                                  className={`key-btn white-key ${isNoteActive ? 'active' : ''} ${isNoteActive && isDormant ? 'dormant' : ''} ${isNotePreviewing ? 'previewing' : ''}`}
                                                  tabIndex={isCurrentOctave ? 0 : -1}
                                                  onPointerDown={(e) => handleKeyPointerDown(e, note)}
                                                  onPointerMove={handleKeyPointerMove}
                                                  onPointerUp={(e) => endKeyHold(e.pointerId)}
                                                  onPointerCancel={(e) => endKeyHold(e.pointerId)}
                                                  onContextMenu={(e) => e.preventDefault()}
                                                  onClick={() => handleKeyClick(note)}
                                                  aria-pressed={isNoteActive}
                                                  aria-label={noteWithOctave}
                                                />
                                              );
                                            })}
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              </>
                            );
                          })()}
                        </>
                      )}
                    </section>
                  )}

                  {sound.sourceType !== 'pluck' && (
                    <section className={`panel-group ${collapsedPanels['ENVELOPE'] ? 'collapsed' : ''}`}>
                      <h2 className="panel-title" onClick={() => togglePanel('ENVELOPE')}>ENVELOPE</h2>
                      {!collapsedPanels['ENVELOPE'] && (
                        <>
                          <div className="control-row">
                            <ControlLabel help="ENVELOPE.Attack">Attack</ControlLabel>
                            <Slider
                              min="0" max="1" step="0.01"
                              value={Math.pow(sound.envAttack / 10, 1 / 3) || 0}
                              onChange={e => update({ envAttack: Math.pow(parseFloat(e.target.value), 3) * 10 })}
                              aria-label="Attack"
                              displayValue={formatSecondsDisplay(sound.envAttack)}
                              formatValue={v => formatSecondsDisplay(Math.pow(v, 3) * 10)}
                            />
                          </div>
                          <div className="control-row">
                            <ControlLabel help="ENVELOPE.Decay">Decay</ControlLabel>
                            <Slider
                              min="0" max="1" step="0.01"
                              value={Math.pow(sound.envDecay / 10, 1 / 3) || 0}
                              onChange={e => update({ envDecay: Math.pow(parseFloat(e.target.value), 3) * 10 })}
                              aria-label="Decay"
                              displayValue={formatSecondsDisplay(sound.envDecay)}
                              formatValue={v => formatSecondsDisplay(Math.pow(v, 3) * 10)}
                            />
                          </div>
                          <div className="control-row">
                            <ControlLabel help="ENVELOPE.Sustain">Sustain</ControlLabel>
                            <Slider
                              min="0" max="1" step="0.01"
                              value={sound.envSustain || 0}
                              onChange={e => update({ envSustain: parseFloat(e.target.value) })}
                              aria-label="Sustain"
                              displayValue={formatPercentDisplay(sound.envSustain || 0)}
                              formatValue={formatPercentDisplay}
                            />
                          </div>
                          <div className="control-row">
                            <ControlLabel help="ENVELOPE.Release">Release</ControlLabel>
                            <Slider
                              min="0" max="1" step="0.01"
                              value={Math.min(1, Math.pow((sound.envRelease || 0) / 30, 1 / 3))}
                              onChange={e => update({ envRelease: Math.pow(parseFloat(e.target.value), 3) * 30 })}
                              aria-label="Release"
                              displayValue={formatSecondsDisplay(sound.envRelease)}
                              formatValue={v => formatSecondsDisplay(Math.pow(v, 3) * 30)}
                            />
                          </div>
                          <div className="control-row" style={{ marginTop: '8px', borderTop: '1px solid var(--border-color)', paddingTop: '8px' }}>
                            <ControlLabel help="ENVELOPE.Length">Length</ControlLabel>
                            <Slider
                              min="0.1"
                              max="1"
                              step="0.05"
                              value={sound.noteLengthRatio ?? 1.0}
                              onChange={e => update({ noteLengthRatio: parseFloat(e.target.value) })}
                              aria-label="Note Length Ratio"
                              displayValue={formatPercentDisplay(sound.noteLengthRatio ?? 1.0)}
                              formatValue={formatPercentDisplay}
                            />
                          </div>
                        </>
                      )}
                    </section>
                  )}

                  <section className={`panel-group ${collapsedPanels['VOLUME'] ? 'collapsed' : ''}`}>
                    <h2 className="panel-title" onClick={() => togglePanel('VOLUME')}>VOLUME</h2>
                    {!collapsedPanels['VOLUME'] && (
                      <>
                        <div className="control-row">
                          <ControlLabel help="VOLUME.Level">Level</ControlLabel>
                          <Slider
                            min="0" max="1" step="0.01"
                            value={sound.volume}
                            onChange={e => update({ volume: parseFloat(e.target.value) })}
                            aria-label="Volume Level"
                            displayValue={formatPercentDisplay(sound.volume)}
                            formatValue={formatPercentDisplay}
                          />
                        </div>

                        <div className={`sub-panel ${collapsedPanels['VOLUME_LFO'] ? 'collapsed' : ''}`} style={{ marginTop: '12px', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px' }}>
                          <h3 className="panel-title" onClick={() => togglePanel('VOLUME_LFO')} >LFO</h3>
                          {!collapsedPanels['VOLUME_LFO'] && (
                            <>
                              <div className="control-row">
                                <ControlLabel help="VOLUME_LFO.Type">Type</ControlLabel>
                                <div className="segmented-control">
                                  {(['sine', 'random'] as LFOType[]).map(t => (
                                    <button key={t} className={`segment-btn ${(sound.volLfoType || 'sine') === t ? 'active' : ''}`}
                                      onClick={() => update({ volLfoType: t })}>
                                      {t === 'sine' ? 'Sine' : 'Random'}
                                    </button>
                                  ))}
                                </div>
                              </div>
                              <div className="control-row" style={{ marginTop: '5px' }}>
                                <ControlLabel help="VOLUME_LFO.Cycle">Cycle</ControlLabel>
                                <RateSlider value={sound.volLfoRate} onChange={v => update({ volLfoRate: v })} aria-label="Volume LFO Rate" />
                              </div>
                              <div className="control-row">
                                <ControlLabel help="VOLUME_LFO.Depth">Depth</ControlLabel>
                                <Slider
                                  min="0" max="1" step="0.01"
                                  value={sound.volLfoDepth ?? 0}
                                  onChange={e => update({ volLfoDepth: parseFloat(e.target.value) })}
                                  aria-label="Volume LFO Depth"
                                  displayValue={formatPercentDisplay(sound.volLfoDepth ?? 0)}
                                  formatValue={formatPercentDisplay}
                                />
                              </div>
                              <CollapsibleControls isOpen={(sound.volLfoType || 'sine') !== 'random'}>
                                <div className="control-row">
                                  <ControlLabel help="VOLUME_LFO.Phase">Phase</ControlLabel>
                                  <Slider
                                    min="0" max="1" step="0.01"
                                    value={sound.volLfoPhaseOffset ?? 0}
                                    onChange={e => update({ volLfoPhaseOffset: parseFloat(e.target.value) })}
                                    aria-label="Volume LFO Phase Offset"
                                    displayValue={formatPercentDisplay(sound.volLfoPhaseOffset ?? 0)}
                                    formatValue={formatPercentDisplay}
                                  />
                                </div>
                              </CollapsibleControls>
                            </>
                          )}
                        </div>
                      </>
                    )}
                  </section>

                  <section className={`panel-group ${collapsedPanels['PAN'] ? 'collapsed' : ''}`}>
                    <h2 className="panel-title" onClick={() => togglePanel('PAN')}>PAN</h2>
                    {!collapsedPanels['PAN'] && (
                      <>
                        <div className="control-row">
                          <Slider
                            min="-1" max="1" step="0.01"
                            value={sound.pan}
                            onChange={e => update({ pan: parseFloat(e.target.value) })}
                            aria-label="Pan"
                            displayValue={formatPanDisplay(sound.pan)}
                            formatValue={formatPanDisplay}
                          />
                        </div>

                        <div className={`sub-panel ${collapsedPanels['PAN_LFO'] ? 'collapsed' : ''}`} style={{ marginTop: '12px', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px' }}>
                          <h3 className="panel-title" onClick={() => togglePanel('PAN_LFO')} >LFO</h3>
                          {!collapsedPanels['PAN_LFO'] && (
                            <>
                              <div className="control-row">
                                <ControlLabel help="PAN_LFO.Type">Type</ControlLabel>
                                <div className="segmented-control">
                                  {(['sine', 'random'] as LFOType[]).map(t => (
                                    <button key={t} className={`segment-btn ${(sound.panLfoType || 'sine') === t ? 'active' : ''}`}
                                      onClick={() => update({ panLfoType: t })}>
                                      {t === 'sine' ? 'Sine' : 'Random'}
                                    </button>
                                  ))}
                                </div>
                              </div>
                              <div className="control-row" style={{ marginTop: '5px' }}>
                                <ControlLabel help="PAN_LFO.Cycle">Cycle</ControlLabel>
                                <RateSlider value={sound.panLfoRate || 30} onChange={v => update({ panLfoRate: v })} aria-label="Pan LFO Rate" />
                              </div>
                              <div className="control-row">
                                <ControlLabel help="PAN_LFO.Depth">Depth</ControlLabel>
                                <Slider
                                  min="0" max="1" step="0.01"
                                  value={sound.panLfoDepth || 0}
                                  onChange={e => update({ panLfoDepth: parseFloat(e.target.value) })}
                                  aria-label="Pan LFO Depth"
                                  displayValue={formatPercentDisplay(sound.panLfoDepth || 0)}
                                  formatValue={formatPercentDisplay}
                                />
                              </div>
                              <CollapsibleControls isOpen={(sound.panLfoType || 'sine') !== 'random'}>
                                <div className="control-row">
                                  <ControlLabel help="PAN_LFO.Phase">Phase</ControlLabel>
                                  <Slider
                                    min="0" max="1" step="0.01"
                                    value={sound.panLfoPhaseOffset ?? 0}
                                    onChange={e => update({ panLfoPhaseOffset: parseFloat(e.target.value) })}
                                    aria-label="Pan LFO Phase Offset"
                                    displayValue={formatPercentDisplay(sound.panLfoPhaseOffset ?? 0)}
                                    formatValue={formatPercentDisplay}
                                  />
                                </div>
                              </CollapsibleControls>
                            </>
                          )}
                        </div>
                      </>
                    )}
                  </section>

                  <section className={`panel-group ${collapsedPanels['FILTER'] ? 'collapsed' : ''}`}>
                    <h2 className="panel-title" onClick={() => togglePanel('FILTER')}>FILTER</h2>
                    {!collapsedPanels['FILTER'] && (
                      <>
                        <div className="control-row">
                          <ControlLabel help="FILTER.High cut">High cut</ControlLabel>
                          <Slider
                            min="0" max="100" step="0.1"
                            value={filterSliderVal}
                            onChange={handleFilterBaseFreqChange}
                            aria-label="Filter High Cut"
                            displayValue={formatFreqDisplay(sound.autoFilterBaseFreq || 8000)}
                            formatValue={v => formatFreqDisplay(Math.pow(10, filterMinLog + (v / 100) * (filterMaxLog - filterMinLog)))}
                          />
                        </div>
                        <div className="control-row">
                          <ControlLabel help="FILTER.Low cut">Low cut</ControlLabel>
                          <Slider
                            min="20" max="1000" step="10"
                            value={sound.lowCutFreq ?? 20}
                            onChange={e => update({ lowCutFreq: parseFloat(e.target.value) })}
                            aria-label="Filter Low Cut"
                            displayValue={(sound.lowCutFreq ?? 20) <= 20 ? 'Off' : `${Math.round(sound.lowCutFreq ?? 20)} Hz`}
                            formatValue={v => v <= 20 ? 'Off' : `${Math.round(v)} Hz`}
                          />
                        </div>

                        <div className={`sub-panel ${collapsedPanels['FILTER_LFO'] ? 'collapsed' : ''}`} style={{ marginTop: '12px', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px' }}>
                          <h3 className="panel-title" onClick={() => togglePanel('FILTER_LFO')} >LFO</h3>
                          {!collapsedPanels['FILTER_LFO'] && (
                            <>
                              <div className="control-row">
                                <ControlLabel help="FILTER_LFO.Type">Type</ControlLabel>
                                <div className="segmented-control">
                                  {(['sine', 'random'] as LFOType[]).map(t => (
                                    <button key={t} className={`segment-btn ${(sound.autoFilterType || 'sine') === t ? 'active' : ''}`}
                                      onClick={() => update({ autoFilterType: t })}>
                                      {t === 'sine' ? 'Sine' : 'Random'}
                                    </button>
                                  ))}
                                </div>
                              </div>
                              <div className="control-row" style={{ marginTop: '5px' }}>
                                <ControlLabel help="FILTER_LFO.Cycle">Cycle</ControlLabel>
                                <RateSlider value={sound.autoFilterRate || 30} onChange={v => update({ autoFilterRate: v })} aria-label="Filter LFO Rate" />
                              </div>
                              <div className="control-row">
                                <ControlLabel help="FILTER_LFO.Depth">Depth</ControlLabel>
                                <Slider
                                  min="0" max="1" step="0.01"
                                  value={(sound.autoFilterOctaves ?? 0) / 10}
                                  onChange={e => update({ autoFilterOctaves: Math.round(parseFloat(e.target.value) * 100) / 10 })}
                                  aria-label="Filter LFO Depth"
                                  displayValue={formatPercentDisplay((sound.autoFilterOctaves ?? 0) / 10)}
                                  formatValue={formatPercentDisplay}
                                />
                              </div>
                              <CollapsibleControls isOpen={(sound.autoFilterType || 'sine') !== 'random'}>
                                <div className="control-row">
                                  <ControlLabel help="FILTER_LFO.Phase">Phase</ControlLabel>
                                  <Slider
                                    min="0" max="1" step="0.01"
                                    value={sound.autoFilterPhaseOffset ?? 0}
                                    onChange={e => update({ autoFilterPhaseOffset: parseFloat(e.target.value) })}
                                    aria-label="Filter LFO Phase Offset"
                                    displayValue={formatPercentDisplay(sound.autoFilterPhaseOffset ?? 0)}
                                    formatValue={formatPercentDisplay}
                                  />
                                </div>
                              </CollapsibleControls>
                            </>
                          )}
                        </div>
                      </>
                    )}
                  </section>

                  <section className={`panel-group ${collapsedPanels['EFFECTS'] ? 'collapsed' : ''}`}>
                    <h2 className="panel-title" onClick={() => togglePanel('EFFECTS')}>EFFECTS</h2>
                    {!collapsedPanels['EFFECTS'] && (
                      <>
                        <div className="control-row">
                          <ControlLabel help="EFFECTS.Reverb">Reverb</ControlLabel>
                          <Slider
                            min="0" max="1" step="0.01"
                            value={sound.reverbAmount}
                            onChange={e => update({ reverbAmount: parseFloat(e.target.value) })}
                            aria-label="Reverb"
                            displayValue={formatPercentDisplay(sound.reverbAmount)}
                            formatValue={formatPercentDisplay}
                          />
                        </div>
                        <div className="control-row">
                          <ControlLabel help="EFFECTS.Granulator">Granulator</ControlLabel>
                          <Slider
                            min="0" max="1" step="0.01"
                            value={sound.granulatorAmount ?? 0}
                            onChange={e => update({ granulatorAmount: parseFloat(e.target.value) })}
                            aria-label="Granulator"
                            displayValue={formatPercentDisplay(sound.granulatorAmount ?? 0)}
                            formatValue={formatPercentDisplay}
                          />
                        </div>
                        <div className="control-row">
                          <ControlLabel help="EFFECTS.Distortion">Distortion</ControlLabel>
                          <Slider
                            min="0" max="1" step="0.01"
                            value={sound.distortionAmount ?? 0}
                            onChange={e => update({ distortionAmount: parseFloat(e.target.value) })}
                            aria-label="Distortion"
                            displayValue={formatPercentDisplay(sound.distortionAmount ?? 0)}
                            formatValue={formatPercentDisplay}
                          />
                        </div>

                        <div className="control-row">
                          <ControlLabel help="EFFECTS.Chorus">Chorus</ControlLabel>
                          <Slider
                            min="0" max="1" step="0.01"
                            value={sound.chorusAmount}
                            onChange={e => update({ chorusAmount: parseFloat(e.target.value) })}
                            aria-label="Chorus"
                            displayValue={formatPercentDisplay(sound.chorusAmount)}
                            formatValue={formatPercentDisplay}
                          />
                        </div>
                        <div className="control-row">
                          <ControlLabel help="EFFECTS.Chebyshev">Chebyshev</ControlLabel>
                          <Slider
                            min="0" max="1" step="0.01"
                            value={sound.chebyshevAmount ?? 0}
                            onChange={e => update({ chebyshevAmount: parseFloat(e.target.value) })}
                            aria-label="Chebyshev"
                            displayValue={formatPercentDisplay(sound.chebyshevAmount ?? 0)}
                            formatValue={formatPercentDisplay}
                          />
                        </div>
                      </>
                    )}
                  </section>

                  <section className={`panel-group ${collapsedPanels['DELAY'] ? 'collapsed' : ''}`}>
                    <h2 className="panel-title" onClick={() => togglePanel('DELAY')}>DELAY</h2>
                    {!collapsedPanels['DELAY'] && (
                      <>
                        <div className="control-row">
                          <ControlLabel help="DELAY.Amount">Amount</ControlLabel>
                          <Slider
                            min="0" max="1" step="0.01"
                            value={sound.delayAmount}
                            onChange={e => update({ delayAmount: parseFloat(e.target.value) })}
                            aria-label="Delay Amount"
                            displayValue={formatPercentDisplay(sound.delayAmount)}
                            formatValue={formatPercentDisplay}
                          />
                        </div>
                        <div className="control-row">
                          <ControlLabel help="DELAY.Time">Time</ControlLabel>
                          <Slider
                            min="0.1" max="5" step="0.01"
                            value={sound.delayTime ?? 0.25}
                            onChange={e => update({ delayTime: parseFloat(e.target.value) })}
                            aria-label="Delay Time"
                            displayValue={formatSecondsDisplay(sound.delayTime ?? 0.25)}
                            formatValue={formatSecondsDisplay}
                          />
                        </div>
                        <div className="control-row">
                          <ControlLabel help="DELAY.Feedback">Feedback</ControlLabel>
                          <Slider
                            min="0.1" max="0.9" step="0.01"
                            value={sound.delayFeedback ?? 0.5}
                            onChange={e => update({ delayFeedback: parseFloat(e.target.value) })}
                            aria-label="Delay Feedback"
                            displayValue={formatPercentDisplay(sound.delayFeedback ?? 0.5)}
                            formatValue={formatPercentDisplay}
                          />
                        </div>
                      </>
                    )}
                  </section>

                  <section className={`panel-group ${collapsedPanels['PITCH'] ? 'collapsed' : ''}`}>
                    <h2 className="panel-title" onClick={() => togglePanel('PITCH')}>PITCH</h2>
                    {!collapsedPanels['PITCH'] && (
                      <>
                        <div className="control-row">
                          <ControlLabel help="PITCH.Detune">Detune</ControlLabel>
                          <Slider
                            min="-50" max="50" step="1"
                            value={sound.detune ?? 0}
                            onChange={e => update({ detune: parseInt(e.target.value, 10) })}
                            aria-label="Detune"
                            displayValue={formatDetuneDisplay(sound.detune ?? 0)}
                            formatValue={formatDetuneDisplay}
                          />
                        </div>

                        <div className={`sub-panel ${collapsedPanels['DETUNE_LFO'] ? 'collapsed' : ''}`} style={{ marginTop: '12px', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px' }}>
                          <h3 className="panel-title" onClick={() => togglePanel('DETUNE_LFO')} >LFO</h3>
                          {!collapsedPanels['DETUNE_LFO'] && (
                            <>
                              <div className="control-row">
                                <ControlLabel help="DETUNE_LFO.Type">Type</ControlLabel>
                                <div className="segmented-control">
                                  {(['sine', 'random'] as LFOType[]).map(t => (
                                    <button key={t} className={`segment-btn ${(sound.detuneLfoType || 'sine') === t ? 'active' : ''}`}
                                      onClick={() => update({ detuneLfoType: t })}>
                                      {t === 'sine' ? 'Sine' : 'Random'}
                                    </button>
                                  ))}
                                </div>
                              </div>
                              <div className="control-row" style={{ marginTop: '5px' }}>
                                <ControlLabel help="DETUNE_LFO.Cycle">Cycle</ControlLabel>
                                <RateSlider value={sound.detuneLfoRate || 30} onChange={v => update({ detuneLfoRate: v })} aria-label="Detune LFO Rate" />
                              </div>
                              <div className="control-row">
                                <ControlLabel help="DETUNE_LFO.Depth">Depth</ControlLabel>
                                <Slider
                                  min="0" max="1" step="0.01"
                                  value={sound.detuneLfoDepth ?? 0}
                                  onChange={e => update({ detuneLfoDepth: parseFloat(e.target.value) })}
                                  aria-label="Detune LFO Depth"
                                  displayValue={formatPercentDisplay(sound.detuneLfoDepth ?? 0)}
                                  formatValue={formatPercentDisplay}
                                />
                              </div>
                              <CollapsibleControls isOpen={(sound.detuneLfoType || 'sine') !== 'random'}>
                                <div className="control-row">
                                  <ControlLabel help="DETUNE_LFO.Phase">Phase</ControlLabel>
                                  <Slider
                                    min="0" max="1" step="0.01"
                                    value={sound.detuneLfoPhaseOffset ?? 0}
                                    onChange={e => update({ detuneLfoPhaseOffset: parseFloat(e.target.value) })}
                                    aria-label="Detune LFO Phase Offset"
                                    displayValue={formatPercentDisplay(sound.detuneLfoPhaseOffset ?? 0)}
                                    formatValue={formatPercentDisplay}
                                  />
                                </div>
                              </CollapsibleControls>
                            </>
                          )}
                        </div>
                      </>
                    )}
                  </section>

                  <section className={`panel-group ${collapsedPanels['MIXES'] ? 'collapsed' : ''}`}>
                    <h2 className="panel-title" onClick={() => togglePanel('MIXES')}>MIXES</h2>
                    {!collapsedPanels['MIXES'] && (
                      <div className="control-row">
                        <ControlLabel help="MIXES.Crossfades">Crossfades</ControlLabel>
                        <div className="segmented-control">
                          <button
                            className={`segment-btn ${!sound.skipCrossfades ? 'active' : ''}`}
                            onClick={() => update({ skipCrossfades: false })}
                          >
                            Play
                          </button>
                          <button
                            className={`segment-btn ${sound.skipCrossfades ? 'active' : ''}`}
                            onClick={() => update({ skipCrossfades: true })}
                          >
                            Skip
                          </button>
                        </div>
                      </div>
                    )}
                  </section>
                </div>
              )}
            </div>
            )
}

function SoundGroupPanel({
  group,
  isExpanded,
  onToggleExpand,
  onUngroup,
  onToggleMute,
  onUpdateGroup,
  isDragging,
  dropPosition,
  onGroupDragStart,
  onGroupDragOver,
  onGroupDrop,
  onGroupDragEnd,
  isStandby,
  children
}: {
  group: SoundGroupState;
  sounds: SoundState[];
  isExpanded: boolean;
  onToggleExpand: () => void;
  onUngroup: () => void;
  onToggleMute: () => void;
  onUpdateGroup: (updates: Partial<SoundGroupState>) => void;
  isDragging: boolean;
  dropPosition: 'above' | 'below' | null;
  onGroupDragStart: (e: React.DragEvent) => void;
  onGroupDragOver: (e: React.DragEvent) => void;
  onGroupDrop: (e: React.DragEvent) => void;
  onGroupDragEnd: (e: React.DragEvent) => void;
  isStandby?: boolean;
  children: React.ReactNode;
}) {
  const [isSettingsExpanded, setIsSettingsExpanded] = useState(false);
  const [canDrag, setCanDrag] = useState(false);
  const playMode = group.playMode ?? 'random';
  const switchProb = group.switchProbability ?? 0;
  const startDelay = Math.max(0, Math.min(0.99, group.startDelay ?? 0));
  const endPadding = Math.max(0, Math.min(0.99, group.endPadding ?? 0));
  const fadeDuration = Math.max(0, Math.min(600, group.fadeDuration ?? 0));

  return (
    <div
      className={`sound-group-panel ${!isExpanded ? 'collapsed' : ''} ${dropPosition ? `drop-indicator-${dropPosition}` : ''}`.trim()}
      draggable={canDrag}
      onMouseDown={(e) => {
        const target = e.target as HTMLElement;
        if (target.closest('input, button, textarea, select, .slider-wrapper, .group-settings-panel, .noise-panel')) {
          setCanDrag(false);
          e.currentTarget.setAttribute('draggable', 'false');
        } else {
          setCanDrag(true);
          e.currentTarget.setAttribute('draggable', 'true');
        }
      }}
      onDragStart={onGroupDragStart}
      onDragOver={onGroupDragOver}
      onDrop={onGroupDrop}
      onDragEnd={(e) => {
        setCanDrag(false);
        e.currentTarget.setAttribute('draggable', 'false');
        onGroupDragEnd(e);
      }}
      style={{ opacity: isDragging ? 0.5 : 1 }}
    >
      <div className="sound-group-header">
        <button
          className="icon-btn expand-btn"
          onClick={onToggleExpand}
          aria-label={isExpanded ? "Collapse group" : "Expand group"}
        >
          <ChevronRightIcon isExpanded={isExpanded} />
        </button>
        <input
          type="text"
          className="noise-name-input"
          value={group.name ?? 'Group'}
          onChange={(e) => onUpdateGroup({ name: e.target.value })}
          aria-label="Group Name"
        />
        <div className="sound-group-header-actions">
          <button
            className="icon-btn ungroup-btn desktop-actions"
            data-tooltip="Ungroup"
            onClick={onUngroup}
            aria-label="Ungroup sounds"
          >
            <UngroupIcon />
          </button>
          <MobileActionMenu
            title={group.name || 'Group'}
            ariaLabel="Group actions"
            items={[
              {
                label: 'Ungroup sounds',
                icon: <UngroupIcon />,
                onClick: onUngroup,
              },
            ]}
          />
          <button
            className={`mute-toggle-btn ${group.isMuted ? '' : (isStandby ? 'standby' : 'active')}`}
            onClick={onToggleMute}
            aria-label={group.isMuted ? "Unmute Sound Group" : (isStandby ? "Mute Sound Group (Standby)" : "Mute Sound Group")}
          />
        </div>
      </div>
      {isExpanded && (
        <div className="sound-group-content">
          <section
            className={`panel-group group-settings-panel ${!isSettingsExpanded ? 'collapsed' : ''}`}
            draggable={false}
          >
            <h2
              className="panel-title"
              onClick={(e) => {
                e.stopPropagation();
                setIsSettingsExpanded(!isSettingsExpanded);
              }}
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0 }}
            >
              SETTINGS
              <div className="icon-btn" style={{ width: '20px', height: '20px', marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <ChevronRightIcon isExpanded={isSettingsExpanded} />
              </div>
            </h2>
            {isSettingsExpanded && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '16px' }} onClick={(e) => e.stopPropagation()}>
                <div className="control-row" style={{ marginTop: 0 }}>
                  <ControlLabel help="GROUP.Play">Play</ControlLabel>
                  <div className="segmented-control" style={{ marginTop: 0 }}>
                    <button
                      className={`segment-btn ${playMode === 'all' ? 'active' : ''}`}
                      onClick={() => onUpdateGroup({ playMode: 'all' })}
                    >
                      All
                    </button>
                    <button
                      className={`segment-btn ${playMode === 'random' ? 'active' : ''}`}
                      onClick={() => onUpdateGroup({ playMode: 'random' })}
                    >
                      Random
                    </button>
                    <button
                      className={`segment-btn ${playMode === 'sequence' ? 'active' : ''}`}
                      onClick={() => onUpdateGroup({ playMode: 'sequence' })}
                    >
                      Seq<span className="hide-on-mobile">uence</span>
                    </button>
                  </div>
                </div>
                <CollapsibleControls isOpen={playMode !== 'all'} inGap>
                  <div className="control-row">
                    <ControlLabel help="GROUP.Switch">Switch</ControlLabel>
                    <Slider
                      min="0"
                      max="1"
                      step="0.01"
                      value={switchProb}
                      onChange={e => onUpdateGroup({ switchProbability: parseFloat(e.target.value) })}
                      aria-label="Group Switch"
                      displayValue={formatPercentDisplay(switchProb)}
                      formatValue={formatPercentDisplay}
                    />
                  </div>
                </CollapsibleControls>
                <div className="control-row">
                  <ControlLabel help="GROUP.Start">Start</ControlLabel>
                  <Slider
                    min="0"
                    max="1"
                    step="0.01"
                    value={startDelay}
                    onChange={e => {
                      const raw = parseFloat(e.target.value);
                      const maxStart = Math.max(0, Math.round((0.99 - endPadding) * 100) / 100);
                      onUpdateGroup({ startDelay: Math.min(raw, maxStart) });
                    }}
                    aria-label="Group Start"
                    displayValue={formatPercentDisplay(startDelay)}
                    formatValue={v => formatPercentDisplay(Math.min(v, Math.max(0, Math.round((0.99 - endPadding) * 100) / 100)))}
                  />
                </div>
                <div className="control-row">
                  <ControlLabel help="GROUP.End">End</ControlLabel>
                  <Slider
                    min="0"
                    max="1"
                    step="0.01"
                    value={endPadding}
                    onChange={e => {
                      const raw = parseFloat(e.target.value);
                      const maxEnd = Math.max(0, Math.round((0.99 - startDelay) * 100) / 100);
                      onUpdateGroup({ endPadding: Math.min(raw, maxEnd) });
                    }}
                    aria-label="Group End"
                    displayValue={formatPercentDisplay(endPadding)}
                    formatValue={v => formatPercentDisplay(Math.min(v, Math.max(0, Math.round((0.99 - startDelay) * 100) / 100)))}
                  />
                </div>
                <CollapsibleControls isOpen={startDelay > 0 || endPadding > 0} inGap>
                  <div className="control-row">
                    <ControlLabel help="GROUP.Fade">Fade</ControlLabel>
                    <Slider
                      min="0"
                      max="600"
                      step="5"
                      value={Math.round(fadeDuration)}
                      onChange={e => onUpdateGroup({ fadeDuration: parseInt(e.target.value, 10) })}
                      aria-label="Group Fade"
                      displayValue={formatSecondsDisplay(fadeDuration)}
                      formatValue={formatSecondsDisplay}
                    />
                  </div>
                </CollapsibleControls>
              </div>
            )}
          </section>
          {children}
        </div>
      )}
    </div>
  );
}

            function formatLength(minutes: number) {
  if (minutes < 60) return `${Math.round(minutes)} m`;
            const hrs = Math.floor(minutes / 60);
            const mins = Math.round(minutes % 60);
  return mins > 0 ? `${hrs}h ${mins} m` : `${hrs} h`;
}

            function formatLengthFullWords(minutes: number) {
  const roundedMinutes = Math.round(minutes);
            if (roundedMinutes < 60) return `${roundedMinutes} minute${roundedMinutes !== 1 ? 's' : ''}`;
            const hrs = Math.floor(roundedMinutes / 60);
            const mins = roundedMinutes % 60;
  return mins > 0 ? `${hrs} hour${hrs !== 1 ? 's' : ''} ${mins} minute${mins !== 1 ? 's' : ''}` : `${hrs} hour${hrs !== 1 ? 's' : ''}`;
}

            function MixDetailScreen() {
  const {togglePlay} = useAudioActions();
            const {state, dispatch} = useAppState();
            const {id} = useParams<{ id: string }>();
            const navigate = useNavigate();

            const [isSettingsExpanded, setIsSettingsExpanded] = useState(false);
            const [isTrackLengthsExpanded, setIsTrackLengthsExpanded] = useState(false);
            const [isMixInfoExpanded, setIsMixInfoExpanded] = useState(false);
            const [isAddTrackOpen, setIsAddTrackOpen] = useState(false);
            const [isEmbedOpen, setIsEmbedOpen] = useState(false);
            const [selectedTracksToAdd, setSelectedTracksToAdd] = useState<string[]>([]);
            const [, setTick] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => setTick(t => t + 1), 500);
    const handleSelectionChange = () => setTick(t => t + 1);
    window.addEventListener('mix-selection-changed', handleSelectionChange);
    return () => {
      clearInterval(interval);
      window.removeEventListener('mix-selection-changed', handleSelectionChange);
    };
  }, []);

  const mix = state.savedMixes.find(m => m.id === id);

  const isMixPlaying = !!mix && state.isPlaying && state.playbackMode === 'mix' && state.currentMixId === mix.id;
  const handleTopPlay = async () => {
    if (!mix) return;
    if (state.playbackMode === 'mix' && state.currentMixId === mix.id) {
      // Pause, or resume from where it was paused
      togglePlay();
    } else {
      // Something else (e.g. a track) is loaded/playing: stop it and start this mix from the beginning
      await audioManager.initialize();
      mixPlayer.stop();
      mixPlayer.pendingSeekItemId = null;
      dispatch({ type: 'LOAD_AND_PLAY_MIX', payload: mix.id });
    }
  };

  const mixContainerRef = useRef<HTMLDivElement>(null);
  const draggedMixIdxRef = useRef<number | null>(null);
  const targetMixSlotRef = useRef<number | null>(null);
  const [draggedIdx, setDraggedIdx] = useState<number | null>(null);
  const [targetSlot, setTargetSlot] = useState<number | null>(null);

  useEffect(() => {
    if (mix) {
      if (state.currentMixId !== mix.id) {
        dispatch({ type: 'LOAD_MIX', payload: mix.id });
      }
      mixPlayer.updateMix(mix, [...state.savedTracks, ...state.communityTracks]);
    }
  }, [mix, dispatch, state.currentMixId, state.savedTracks, state.communityTracks]);

  if (!mix) return <NotFoundScreen type="Mix" />;

  const updateSettings = (updates: Partial<MixState>) => {
    dispatch({ type: 'UPDATE_MIX_SETTINGS', payload: updates });
    if (mix) {
      const updatedMix = { ...mix, ...updates };
      mixPlayer.updateMix(updatedMix, [...state.savedTracks, ...state.communityTracks]);
    }
  };

  const handleMixDragStart = (e: React.DragEvent, index: number) => {
    const target = e.target as HTMLElement;
    if (target.closest('input, button, textarea, select')) {
      e.preventDefault();
      return;
    }
    draggedMixIdxRef.current = index;
    setDraggedIdx(index);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleMixDragOver = (e: React.DragEvent) => {
    const sourceIdx = draggedMixIdxRef.current;
    if (sourceIdx === null) return;

    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';

    const items = mixContainerRef.current?.querySelectorAll<HTMLElement>('.track-list-item');
    if (!items || items.length === 0) return;

    const mouseY = e.clientY;
    let chosenSlot = items.length;

    for (let i = 0; i < items.length; i++) {
      const rect = items[i].getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      if (mouseY < midY) {
        chosenSlot = i;
        break;
      }
    }

    if (targetMixSlotRef.current !== chosenSlot) {
      targetMixSlotRef.current = chosenSlot;
      setTargetSlot(chosenSlot);
    }
  };

  const handleMixDrop = (e: React.DragEvent) => {
    const sourceIndex = draggedMixIdxRef.current;
    const slot = targetMixSlotRef.current;
    if (sourceIndex === null) return;

    e.preventDefault();
    e.stopPropagation();

    if (slot !== null) {
      if (slot !== sourceIndex && slot !== sourceIndex + 1) {
        const destIndex = slot > sourceIndex ? slot - 1 : slot;
        dispatch({ type: 'REORDER_MIX_ITEMS', payload: { sourceIndex, destIndex } });
      }
    }

    draggedMixIdxRef.current = null;
    targetMixSlotRef.current = null;
    setDraggedIdx(null);
    setTargetSlot(null);
  };

  const handleMixDragEnd = () => {
    draggedMixIdxRef.current = null;
    targetMixSlotRef.current = null;
    setDraggedIdx(null);
    setTargetSlot(null);
  };

              const isStopAfterActive = mix.shuffle && !mix.repeat;
              const maxStopAfter = Math.max(1, mix.items.length);
              const effectiveStopAfter = isStopAfterActive && mix.stopAfter !== undefined
                ? Math.min(Math.max(1, mix.stopAfter), maxStopAfter)
                : mix.items.length;

              let currentMixLengthMin = mix.lengthMinutes + (mix.items.length > 1 ? (mix.items.length - 1) * mix.crossFadeMinutes : 0);
              if (isStopAfterActive && effectiveStopAfter < mix.items.length) {
                if (mixPlayer.currentMixId === mix.id && mixPlayer.mixDurationSec > 0) {
                  currentMixLengthMin = mixPlayer.mixDurationSec / 60;
                } else {
                  const N = mix.items.length;
                  const crossfadeSec = mix.crossFadeMinutes * 60;
                  const totalLengthSec = mix.lengthMinutes * 60;
                  const fullTargetDuration = totalLengthSec + (N > 1 ? (N - 1) * crossfadeSec : 0);
                  const avgItemSec = fullTargetDuration / N;
                  const estSec = effectiveStopAfter * avgItemSec - (effectiveStopAfter > 1 ? (effectiveStopAfter - 1) * crossfadeSec : 0);
                  currentMixLengthMin = estSec / 60;
                }
              }

              return (
              <div
                className="app-container"
                onDragOver={handleMixDragOver}
                onDrop={handleMixDrop}
              >
                <SectionTabs activeTab="library" />
                <div className="top-play-area">
                  <button
                    className="tracks-nav-btn"
                    onClick={() => navigate('/mixes')}
                    aria-label="Back to Tracks"
                  >
                    <img src={`${import.meta.env.BASE_URL}grid-icon.png`} alt="Back to mixes" className="grid-icon-img" />
                  </button>
                  <button
                    className="play-button"
                    onClick={handleTopPlay}
                    aria-label={isMixPlaying ? "Pause" : "Play"}
                  >
                    {isMixPlaying ? <PauseIcon /> : <PlayIcon />}
                  </button>
                  <RecordButton
                    name={mix.name}
                    isMix
                    isPlaying={isMixPlaying}
                    onEnsurePlaying={handleTopPlay}
                  />
                </div>

                <header className="track-header" style={{ marginBottom: '24px', flexDirection: 'column', gap: '8px' }}>
                  <input
                    type="text"
                    className="track-name-input"
                    value={mix.name}
                    onChange={(e) => updateSettings({ name: e.target.value })}
                    aria-label="Mix Name"
                    placeholder="Name your mix..."
                    style={{ textAlign: 'center' }}
                  />
                  <div style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', opacity: 0.8, letterSpacing: '0.5px' }}>
                    {mix.items.length > 0 && (
                      <>
                        {isStopAfterActive && effectiveStopAfter < mix.items.length
                          ? `${effectiveStopAfter} of ${mix.items.length} tracks`
                          : `${mix.items.length} track${mix.items.length !== 1 ? 's' : ''}`}
                        {` \u00B7 ${formatLengthFullWords(currentMixLengthMin)}`}
                      </>
                    )}
                  </div>
                </header>

                <main
                  className="main-content"
                  onDragOver={handleMixDragOver}
                  onDrop={handleMixDrop}
                >
                  <section className={`panel-group ${!isSettingsExpanded ? 'collapsed' : ''}`} style={{ marginBottom: '24px' }}>
                    <h2 className="panel-title" onClick={() => setIsSettingsExpanded(!isSettingsExpanded)} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0 }}>
                      MIX SETTINGS
                      <div className="icon-btn" style={{ width: '20px', height: '20px', marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <ChevronRightIcon isExpanded={isSettingsExpanded} />
                      </div>
                    </h2>
                    {isSettingsExpanded && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '16px' }}>
                        <div className={`sub-panel ${!isMixInfoExpanded ? 'collapsed' : ''}`} style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px' }}>
                          <h3 className="panel-title" onClick={() => setIsMixInfoExpanded(!isMixInfoExpanded)} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0, cursor: 'pointer' }}>
                            MIX INFO
                            <div className="icon-btn" style={{ width: '20px', height: '20px', marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <ChevronRightIcon isExpanded={isMixInfoExpanded} />
                            </div>
                          </h3>
                          {isMixInfoExpanded && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '16px' }}>
                              <div className="control-row" style={{ marginTop: '0' }}>
                                <ControlLabel help="MIX.Author">Author</ControlLabel>
                                <div className="slider-wrapper">
                                  <input
                                    type="text"
                                    style={{ width: '100%', height: '36px', backgroundColor: '#111111', border: '1px solid transparent', borderRadius: '16px', color: 'var(--text-primary)', fontSize: '0.95rem', fontWeight: 500, padding: '0 14px', textAlign: 'left', transition: 'all 0.2s ease', boxSizing: 'border-box', fontFamily: 'inherit' }}
                                    value={mix.author || ''}
                                    onChange={e => updateSettings({ author: e.target.value })}
                                    aria-label="Mix Author"
                                  />
                                </div>
                              </div>
                              <div className="control-row" style={{ alignItems: 'flex-start' }}>
                                <ControlLabel help="MIX.Notes" style={{ paddingTop: '10px' }}>Notes</ControlLabel>
                                <div className="slider-wrapper">
                                  <textarea
                                    style={{ width: '100%', backgroundColor: '#111111', border: '1px solid transparent', borderRadius: '16px', color: 'var(--text-primary)', fontSize: '0.95rem', fontWeight: 500, padding: '10px 14px', textAlign: 'left', minHeight: '120px', resize: 'vertical', lineHeight: '1.5', transition: 'all 0.2s ease', boxSizing: 'border-box', fontFamily: 'inherit' }}
                                    value={mix.notes || ''}
                                    onChange={e => updateSettings({ notes: e.target.value })}
                                    aria-label="Mix Notes"
                                  />
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                        <div className={`sub-panel ${!isTrackLengthsExpanded ? 'collapsed' : ''}`} style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px' }}>
                          <h3 className="panel-title" onClick={() => setIsTrackLengthsExpanded(!isTrackLengthsExpanded)} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0, cursor: 'pointer' }}>
                            TRACK LENGTHS
                            <div className="icon-btn" style={{ width: '20px', height: '20px', marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <ChevronRightIcon isExpanded={isTrackLengthsExpanded} />
                            </div>
                          </h3>
                          {isTrackLengthsExpanded && (() => {
                            const lengthVariance = mix.lengthVariance ?? 'random';
                            const totalWeight = mix.items.reduce((sum, it) => sum + (it.weight || 1), 0);
                            return (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '16px' }}>
                                <div className="control-row" style={{ marginTop: '0' }}>
                                  <ControlLabel help="MIX.Variance">Variance</ControlLabel>
                                  <div className="segmented-control" style={{ marginTop: 0 }}>
                                    <button
                                      className={`segment-btn ${lengthVariance === 'random' ? 'active' : ''}`}
                                      onClick={() => updateSettings({ lengthVariance: 'random' })}
                                    >
                                      Random
                                    </button>
                                    <button
                                      className={`segment-btn ${lengthVariance === 'ratios' ? 'active' : ''}`}
                                      onClick={() => updateSettings({ lengthVariance: 'ratios' })}
                                    >
                                      Ratios
                                    </button>
                                  </div>
                                </div>
                                <CollapsibleControls isOpen={lengthVariance === 'random'} inGap>
                                  <div className="control-row">
                                    <ControlLabel help="MIX.VarianceAmount">Amount</ControlLabel>
                                    <Slider
                                      min="0"
                                      max="1"
                                      step="0.01"
                                      value={mix.spread || 0}
                                      onChange={e => updateSettings({ spread: parseFloat(e.target.value) })}
                                      aria-label="Variance amount"
                                      displayValue={formatPercentDisplay(mix.spread || 0)}
                                      formatValue={formatPercentDisplay}
                                    />
                                  </div>
                                </CollapsibleControls>
                                <CollapsibleControls isOpen={lengthVariance === 'ratios'} inGap>
                                  {mix.items.length === 0 ? (
                                    <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', padding: '8px 0' }}>
                                      Add tracks to the mix to adjust their length ratios.
                                    </div>
                                  ) : (
                                    mix.items.map(item => {
                                      const track = state.savedTracks.find(t => t.id === item.trackId) || state.communityTracks.find(t => t.id === item.trackId);
                                      const trackName = track?.name || 'Unknown Track';
                                      const fraction = totalWeight > 0 ? (item.weight || 1) / totalWeight : 1 / mix.items.length;
                                      return (
                                        <div key={item.id} className="control-row track-length-row">
                                          <span className="track-length-label" title={trackName}>{trackName}</span>
                                          <Slider
                                            min="0"
                                            max="1"
                                            step="0.005"
                                            value={fraction}
                                            disabled={mix.items.length <= 1}
                                            onChange={e => dispatch({
                                              type: 'UPDATE_MIX_ITEM_WEIGHT',
                                              payload: { itemId: item.id, fraction: parseFloat(e.target.value) }
                                            })}
                                            aria-label={`${trackName} length ratio`}
                                            displayValue={`${Math.round(fraction * 100)}%`}
                                            formatValue={v => `${Math.round(v * 100)}%`}
                                          />
                                        </div>
                                      );
                                    })
                                  )}
                                </CollapsibleControls>
                              </div>
                            );
                          })()}
                        </div>
                        <div className="control-row">
                          <ControlLabel help="MIX.Length">Mix length</ControlLabel>
                          <Slider
                            min={Math.log10(5)}
                            max={Math.log10(480)}
                            step="0.01"
                            value={Math.log10(mix.lengthMinutes)}
                            onChange={e => updateSettings({ lengthMinutes: Math.pow(10, parseFloat(e.target.value)) })}
                            displayValue={formatLength(mix.lengthMinutes + (mix.items.length > 1 ? (mix.items.length - 1) * mix.crossFadeMinutes : 0))}
                            formatValue={v => formatLength(Math.pow(10, v) + (mix.items.length > 1 ? (mix.items.length - 1) * mix.crossFadeMinutes : 0))}
                          />
                        </div>
                        <div className="control-row">
                          <ControlLabel help="MIX.Repeat">Repeat</ControlLabel>
                          <div className="segmented-control" style={{ marginTop: '0', width: '50%' }}>
                            <button className={`segment-btn ${!mix.repeat ? 'active' : ''}`} onClick={() => updateSettings({ repeat: false })}>Off</button>
                            <button className={`segment-btn ${mix.repeat ? 'active' : ''}`} onClick={() => updateSettings({ repeat: true })}>On</button>
                          </div>
                        </div>
                        <div className="control-row">
                          <ControlLabel help="MIX.Shuffle">Shuffle</ControlLabel>
                          <div className="segmented-control" style={{ marginTop: '0', width: '50%' }}>
                            <button className={`segment-btn ${!mix.shuffle ? 'active' : ''}`} onClick={() => updateSettings({ shuffle: false })}>Off</button>
                            <button className={`segment-btn ${mix.shuffle ? 'active' : ''}`} onClick={() => updateSettings({ shuffle: true })}>On</button>
                          </div>
                        </div>
                        <CollapsibleControls isOpen={mix.shuffle && !mix.repeat} inGap>
                          <div className="control-row">
                            <ControlLabel help="MIX.Stop after">Stop after</ControlLabel>
                            <Slider
                              min="1"
                              max={Math.max(1, mix.items.length)}
                              step="1"
                              value={effectiveStopAfter}
                              onChange={e => updateSettings({ stopAfter: parseInt(e.target.value, 10) })}
                              displayValue={`${effectiveStopAfter} track${effectiveStopAfter !== 1 ? 's' : ''}`}
                              formatValue={v => `${Math.round(v)} track${Math.round(v) !== 1 ? 's' : ''}`}
                              aria-label="Stop after"
                            />
                          </div>
                        </CollapsibleControls>
                        <div className="control-row">
                          <ControlLabel help="MIX.Fade in">Fade in</ControlLabel>
                          <Slider
                            min="0" max="600" step="5"
                            value={Math.round(mix.fadeInMinutes * 60)}
                            onChange={e => updateSettings({ fadeInMinutes: parseInt(e.target.value) / 60 })}
                            displayValue={formatSecondsDisplay(mix.fadeInMinutes * 60)}
                            formatValue={formatSecondsDisplay}
                          />
                        </div>
                        <div className="control-row">
                          <ControlLabel help="MIX.Fade out">Fade out</ControlLabel>
                          <Slider
                            min="0" max="600" step="5"
                            value={Math.round(mix.fadeOutMinutes * 60)}
                            onChange={e => updateSettings({ fadeOutMinutes: parseInt(e.target.value) / 60 })}
                            displayValue={formatSecondsDisplay(mix.fadeOutMinutes * 60)}
                            formatValue={formatSecondsDisplay}
                          />
                        </div>
                        <div className="control-row">
                          <ControlLabel help="MIX.X fade">X fade</ControlLabel>
                          {(() => {
                            const maxCrossFadeSec = Math.round(getMaxCrossFadeMinutes(mix) * 60);
                            const currentCrossFadeSec = Math.min(Math.round(mix.crossFadeMinutes * 60), maxCrossFadeSec);
                            return (
                              <Slider
                                min="0" max={maxCrossFadeSec} step="5"
                                value={currentCrossFadeSec}
                                onChange={e => updateSettings({ crossFadeMinutes: parseInt(e.target.value, 10) / 60 })}
                                displayValue={formatSecondsDisplay(currentCrossFadeSec)}
                                formatValue={formatSecondsDisplay}
                              />
                            );
                          })()}
                        </div>
                      </div>
                    )}
                  </section>

                  <div
                    ref={mixContainerRef}
                    className="track-list"
                    style={{ marginTop: '0' }}
                    onDragOver={handleMixDragOver}
                    onDrop={handleMixDrop}
                  >
                    {mix.items.map((item, index) => {
                      const track = state.savedTracks.find(t => t.id === item.trackId);
                      if (!track) return null;
                      const isMixLoaded = state.playbackMode === 'mix' && state.currentMixId === mix.id;
 const isTrackPlaying = isMixLoaded && state.isPlaying && mixPlayer.isTrackPlaying(item.id);

                      const N = mix.items.length;
                      const totalLengthSec = mix.lengthMinutes * 60;
                      const crossfadeSec = Math.min(mix.crossFadeMinutes, getMaxCrossFadeMinutes(mix)) * 60;
                      const totalTargetDuration = totalLengthSec + (N > 1 ? (N - 1) * crossfadeSec : 0);
                      const totalWeight = mix.items.reduce((sum, it) => sum + (it.weight || 1), 0);
                      const itemWeight = item.weight || 1;
                      const itemLengthSec = (itemWeight / totalWeight) * totalTargetDuration;
                      let itemTimeString = '';
                      if (itemLengthSec >= 3600) {
                        itemTimeString = formatLength(itemLengthSec / 60);
                      } else {
                        const m = Math.floor(itemLengthSec / 60);
                        const s = Math.floor(itemLengthSec % 60).toString().padStart(2, '0');
                        itemTimeString = `${m}:${s}`;
                      }

                      const isAbove = draggedIdx !== null && targetSlot === index && targetSlot !== draggedIdx && targetSlot !== draggedIdx + 1;
                      const isBelow = draggedIdx !== null && targetSlot === mix.items.length && index === mix.items.length - 1 && targetSlot !== draggedIdx && targetSlot !== draggedIdx + 1;
                      const dropPosition: 'above' | 'below' | null = isAbove ? 'above' : (isBelow ? 'below' : null);
                      const dropClass = dropPosition ? `drop-indicator-${dropPosition}` : '';

                      return (
                        <div
                          key={item.id}
                          className={`track-list-item ${dropClass}`.trim()}
                          draggable
                          onDragStart={(e) => handleMixDragStart(e, index)}
                          onDragOver={handleMixDragOver}
                          onDrop={handleMixDrop}
                          onDragEnd={handleMixDragEnd}
                          style={{ opacity: draggedIdx === index ? 0.5 : 1 }}
                        >
                          <div className="track-list-item-main">
                            <button
                              className={`track-play-btn ${isTrackPlaying ? 'active' : ''}`}
                              onClick={async (e) => {
                                e.stopPropagation();
                                if (isTrackPlaying || (isMixLoaded && mixPlayer.isTrackPaused(item.id))) {
                                  // Playing -> pause; paused -> resume from where it was paused
                                  togglePlay();
                                } else {
                                  await audioManager.initialize();
                                  mixPlayer.pendingSeekItemId = item.id;
                                  if (!isMixLoaded) mixPlayer.stop(); // outside track playing: start fresh
                                  if (!state.isPlaying || !isMixLoaded) {
                                    dispatch({ type: 'LOAD_AND_PLAY_MIX', payload: mix.id });
                                  } else {
                                    mixPlayer.seekToItem(item.id);
                                    mixPlayer.pendingSeekItemId = null;
                                  }
                                }
                                setTick(t => t + 1);
                              }}
                            >
                              <div className="track-play-icon-circle">
                                {isTrackPlaying ? <PauseIcon /> : <PlayIcon />}
                              </div>
                            </button>
                            <div
                              role="link"
                              tabIndex={0}
                              onClick={() => navigate(`/tracks/${track.id}`)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  navigate(`/tracks/${track.id}`);
                                }
                              }}
                              style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, cursor: 'pointer' }}
                            >
                              <span className="track-item-name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{track.name}</span>
                              <span style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', opacity: 0.8, fontVariantNumeric: 'tabular-nums', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {(() => {
                                  const byline = formatTrackByline(track);
                                  return byline ? `${byline} \u00B7 ${itemTimeString}` : itemTimeString;
                                })()}
                              </span>
                            </div>
                          </div>
                          <div className="track-list-item-actions desktop-actions">
                            <button className="icon-btn" data-tooltip="Duplicate" onClick={() => dispatch({ type: 'ADD_TRACK_TO_MIX', payload: item.trackId })} aria-label="Duplicate Track">
                              <DuplicateIcon />
                            </button>
                            <button className="icon-btn delete-btn" data-tooltip="Remove" onClick={() => dispatch({ type: 'REMOVE_MIX_ITEM', payload: item.id })} aria-label="Remove Track">
                              <TrashIcon />
                            </button>
                          </div>
                          <MobileActionMenu
                            title={track.name}
                            ariaLabel="Track actions"
                            items={[
                              {
                                label: 'Duplicate in mix',
                                icon: <DuplicateIcon />,
                                onClick: () => dispatch({ type: 'ADD_TRACK_TO_MIX', payload: item.trackId }),
                              },
                              {
                                label: 'Remove from mix',
                                icon: <TrashIcon />,
                                onClick: () => dispatch({ type: 'REMOVE_MIX_ITEM', payload: item.id }),
                                destructive: true,
                              },
                            ]}
                          />
                          <PlaybackProgressBar visible={isTrackPlaying} mixItemId={item.id} />
                        </div>
                      )
                    })}
                  </div>

                  <div className="create-track-container" style={{ marginTop: '20px' }}>
                    <button className="create-track-btn" onClick={() => {
                      setSelectedTracksToAdd([]);
                      setIsAddTrackOpen(true);
                    }}>Add tracks</button>
                    <div className="detail-actions-row">
                      <button
                        type="button"
                        className="detail-action-btn"
                        onClick={() => setIsEmbedOpen(true)}
                      >
                        <EmbedIcon />
                        <span>Embed</span>
                      </button>
                      <button
                        type="button"
                        className="detail-action-btn"
                        onClick={() => exportMixJson(mix, state.savedTracks)}
                      >
                        <ExportIcon />
                        <span>Export</span>
                      </button>
                      <button
                        type="button"
                        className="detail-action-btn"
                        onClick={() => {
                          dispatch({ type: 'DUPLICATE_MIX', payload: mix.id });
                          dispatch({ type: 'SET_TOAST', payload: 'Mix duplicated' });
                        }}
                      >
                        <DuplicateIcon />
                        <span>Duplicate</span>
                      </button>
                      <button
                        type="button"
                        className="detail-action-btn destructive"
                        onClick={() => {
                          if (state.playbackMode === 'mix' && state.currentMixId === mix.id) {
                            mixPlayer.stop();
                          }
                          dispatch({ type: 'DELETE_MIX', payload: mix.id });
                          navigate('/mixes', { replace: true });
                        }}
                      >
                        <TrashIcon />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>

                </main>

                {isAddTrackOpen && (
                  <div className="modal-overlay">
                    <div className="modal-track-list">
                      <div className="modal-header">
                        <div style={{ width: '40px' }} /> {/* Spacer to align title */}
                        <h2 className="modal-title">Select tracks</h2>
                        <button className="modal-close-btn" onClick={() => setIsAddTrackOpen(false)} aria-label="Close modal">
                          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="18" y1="6" x2="6" y2="18"></line>
                            <line x1="6" y1="6" x2="18" y2="18"></line>
                          </svg>
                        </button>
                      </div>
                      {state.savedTracks.map(t => {
                        const isSelected = selectedTracksToAdd.includes(t.id);
                        return (
                          <div
                            key={t.id}
                            className={`modal-track-item ${isSelected ? 'selected' : ''}`}
                            onClick={() => {
                              if (isSelected) {
                                setSelectedTracksToAdd(prev => prev.filter(id => id !== t.id));
                              } else {
                                setSelectedTracksToAdd(prev => [...prev, t.id]);
                              }
                            }}
                          >
                            <div className="custom-checkbox" />
                            <span style={{ fontSize: '1.1rem' }}>{t.name}</span>
                          </div>
                        );
                      })}

                      <div className="modal-actions">
                        <button
                          className="create-track-btn"
                          onClick={() => {
                            selectedTracksToAdd.forEach(id => {
                              dispatch({ type: 'ADD_TRACK_TO_MIX', payload: id });
                            });
                            setIsAddTrackOpen(false);
                            setSelectedTracksToAdd([]);
                          }}
                          disabled={selectedTracksToAdd.length === 0}
                          style={{ opacity: selectedTracksToAdd.length === 0 ? 0.5 : 1 }}
                        >
                          Add tracks to mix
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                <EmbedModal
                  isOpen={isEmbedOpen}
                  onClose={() => setIsEmbedOpen(false)}
                  onCopied={() => dispatch({ type: 'SET_TOAST', payload: 'Embed code copied' })}
                  kind="mix"
                  mix={mix}
                  savedTracks={state.savedTracks}
                  communityTracks={state.communityTracks}
                  communityMixes={state.communityMixes}
                />
              </div>
              );
}


const useAudioActions = () => {
  const {dispatch} = useAppState();
              return {
                togglePlay: useCallback(async () => {
                await audioManager.initialize();
              dispatch({type: 'TOGGLE_PLAY' });
    }, [dispatch])
  };
};

              function NotFoundScreen({type}: {type ?: string}) {
  const navigate = useNavigate();
              return (
              <div className="app-container load-screen">
                <div style={{ textAlign: 'center', marginTop: '100px' }}>
                  <h2>{type ? `${type} not found` : '404 - Page not found'}</h2>
                  <button className="create-track-btn" onClick={() => navigate('/tracks')} style={{ marginTop: '20px' }}>
                    Back to home
                  </button>
                </div>
              </div>
              );
}

              function AboutScreen() {
  const navigate = useNavigate();
  const handleClose = useCallback(() => {
    if (window.history.state && window.history.state.idx > 0) {
      navigate(-1);
    } else {
      navigate('/tracks');
    }
  }, [navigate]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  return (
              <div className="app-container load-screen about-screen">
                <div className="about-close-bar">
                  <button
                    className="modal-close-btn about-close-btn"
                    onClick={handleClose}
                    aria-label="Close about page"
                    title="Close (Esc)"
                  >
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="18" y1="6" x2="6" y2="18"></line>
                      <line x1="6" y1="6" x2="18" y2="18"></line>
                    </svg>
                  </button>
                </div>
                <div className="modal-track-list" style={{ maxWidth: '800px', backgroundColor: 'transparent', margin: '0 auto 40px auto' }}>
                  <div style={{ textAlign: 'center', marginBottom: '32px' }}>
                    <img src={`${import.meta.env.BASE_URL}doom-logo.png`} alt="Doom Loop Logo" style={{ width: '50%', height: 'auto', opacity: 0.8 }} />
                  </div>
                  <div className="markdown-content">
                    <ReactMarkdown>{aboutMarkdown}</ReactMarkdown>
                  </div>
                  <div className="modal-actions" style={{ marginTop: '48px' }}>
                    <button className="create-track-btn" onClick={handleClose}>
                      Go Back
                    </button>
                  </div>
                </div>
              </div>
              );
}

              function PrivacyScreen() {
  const navigate = useNavigate();
  const handleClose = useCallback(() => {
    if (window.history.state && window.history.state.idx > 0) {
      navigate(-1);
    } else {
      navigate('/tracks');
    }
  }, [navigate]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  return (
              <div className="app-container load-screen about-screen">
                <div className="about-close-bar">
                  <button
                    className="modal-close-btn about-close-btn"
                    onClick={handleClose}
                    aria-label="Close privacy notice"
                    title="Close (Esc)"
                  >
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="18" y1="6" x2="6" y2="18"></line>
                      <line x1="6" y1="6" x2="18" y2="18"></line>
                    </svg>
                  </button>
                </div>
                <div className="modal-track-list" style={{ maxWidth: '800px', backgroundColor: 'transparent', margin: '0 auto 40px auto' }}>
                  <div className="markdown-content">
                    <ReactMarkdown>{privacyMarkdown}</ReactMarkdown>
                  </div>
                  <div className="modal-actions" style={{ marginTop: '48px' }}>
                    <button className="create-track-btn" onClick={handleClose}>
                      Go Back
                    </button>
                  </div>
                </div>
              </div>
              );
}

              function TrackDetailScreen() {
  const {state, dispatch} = useAppState();
              const {id} = useParams<{ id: string }>();
              const navigate = useNavigate();
              const {togglePlay} = useAudioActions();
              const [isSettingsExpanded, setIsSettingsExpanded] = useState(false);
              const [isTrackEffectsExpanded, setIsTrackEffectsExpanded] = useState(false);
              const [isReverbExpanded, setIsReverbExpanded] = useState(false);
              const [isGranulatorExpanded, setIsGranulatorExpanded] = useState(false);
              const [isGroupSettingsExpanded, setIsGroupSettingsExpanded] = useState(false);
              const [isInfoExpanded, setIsInfoExpanded] = useState(false);
              const [isEmbedOpen, setIsEmbedOpen] = useState(false);

  const currentTrack = state.savedTracks.find(t => t.id === id);

  const trackItems = getTrackItems(state.sounds, state.soundGroups);
  const [collapsedGroupIds, setCollapsedGroupIds] = useState<Set<string>>(new Set());

  const toggleGroupCollapse = (groupId: string) => {
    setCollapsedGroupIds(prev => {
      const next = new Set(prev);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  };

  const containerRef = useRef<HTMLDivElement>(null);

  interface DraggedSound {
    type: 'sound';
    soundId: string;
    groupId?: string;
  }

  interface DraggedGroup {
    type: 'group';
    groupId: string;
  }

  type DraggedEntity = DraggedSound | DraggedGroup;

  type DropTargetState =
    | { kind: 'group-sound'; targetSoundId: string }
    | { kind: 'top-item'; itemIndex: number; position: 'above' | 'below' }
    | { kind: 'group-sound-slot'; groupId: string; soundIndexInGroup: number; position: 'above' | 'below' }
    | { kind: 'empty-group'; groupId: string }
    | null;

  const draggedEntityRef = useRef<DraggedEntity | null>(null);
  const [draggedEntity, setDraggedEntity] = useState<DraggedEntity | null>(null);

  const dropTargetRef = useRef<DropTargetState>(null);
  const [dropTarget, setDropTarget] = useState<DropTargetState>(null);

  const onSoundDragStart = (e: React.DragEvent, sound: SoundState) => {
    const target = e.target as HTMLElement;
    if (target.closest('input, button, textarea, select, .noise-controls, .slider-wrapper, .chord-input, .step-sequencer-control')) {
      e.preventDefault();
      return;
    }
    e.stopPropagation();
    const entity: DraggedEntity = { type: 'sound', soundId: sound.id, groupId: sound.groupId };
    draggedEntityRef.current = entity;
    setDraggedEntity(entity);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', sound.id);
  };

  const onGroupDragStart = (e: React.DragEvent, group: SoundGroupState) => {
    const target = e.target as HTMLElement;
    if (target.closest('input, button, textarea, select, .noise-panel, .noise-controls, .slider-wrapper, .group-settings-panel')) {
      e.preventDefault();
      return;
    }
    const entity: DraggedEntity = { type: 'group', groupId: group.id };
    draggedEntityRef.current = entity;
    setDraggedEntity(entity);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', group.id);
  };

  const handleStandaloneSoundDragOver = (e: React.DragEvent, sound: SoundState, itemIndex: number) => {
    const dragged = draggedEntityRef.current;
    if (!dragged) return;

    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';

    if (dragged.type === 'sound') {
      if (dragged.soundId === sound.id) {
        if (dropTargetRef.current !== null) {
          dropTargetRef.current = null;
          setDropTarget(null);
        }
        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const yRatio = (e.clientY - rect.top) / rect.height;

      let target: DropTargetState;
      if (yRatio >= 0.2 && yRatio <= 0.8) {
        target = { kind: 'group-sound', targetSoundId: sound.id };
      } else if (yRatio < 0.2) {
        target = { kind: 'top-item', itemIndex, position: 'above' };
      } else {
        target = { kind: 'top-item', itemIndex, position: 'below' };
      }

      dropTargetRef.current = target;
      setDropTarget(target);
    } else if (dragged.type === 'group') {
      const rect = e.currentTarget.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      const position = e.clientY < midY ? 'above' : 'below';
      const target: DropTargetState = { kind: 'top-item', itemIndex, position };
      dropTargetRef.current = target;
      setDropTarget(target);
    }
  };

  const handleGroupSoundDragOver = (e: React.DragEvent, sound: SoundState, groupId: string, soundIndexInGroup: number) => {
    const dragged = draggedEntityRef.current;
    if (!dragged) return;

    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';

    if (dragged.type === 'sound') {
      if (dragged.soundId === sound.id) {
        if (dropTargetRef.current !== null) {
          dropTargetRef.current = null;
          setDropTarget(null);
        }
        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      const position = e.clientY < midY ? 'above' : 'below';
      const target: DropTargetState = { kind: 'group-sound-slot', groupId, soundIndexInGroup, position };
      dropTargetRef.current = target;
      setDropTarget(target);
    } else if (dragged.type === 'group') {
      const groupItemIndex = trackItems.findIndex(it => it.type === 'group' && it.group.id === groupId);
      if (groupItemIndex !== -1 && dragged.groupId !== groupId) {
        const groupPanel = e.currentTarget.closest('.sound-group-panel');
        const rect = groupPanel ? groupPanel.getBoundingClientRect() : e.currentTarget.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        const position = e.clientY < midY ? 'above' : 'below';
        const target: DropTargetState = { kind: 'top-item', itemIndex: groupItemIndex, position };
        dropTargetRef.current = target;
        setDropTarget(target);
      }
    }
  };

  const handleGroupPanelDragOver = (e: React.DragEvent, group: SoundGroupState, itemIndex: number) => {
    const dragged = draggedEntityRef.current;
    if (!dragged) return;

    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';

    const rect = e.currentTarget.getBoundingClientRect();
    const yRatio = (e.clientY - rect.top) / rect.height;

    if (dragged.type === 'group') {
      if (dragged.groupId === group.id) {
        if (dropTargetRef.current !== null) {
          dropTargetRef.current = null;
          setDropTarget(null);
        }
        return;
      }
      const position = yRatio < 0.5 ? 'above' : 'below';
      const target: DropTargetState = { kind: 'top-item', itemIndex, position };
      dropTargetRef.current = target;
      setDropTarget(target);
    } else if (dragged.type === 'sound') {
      if (yRatio < 0.15) {
        const target: DropTargetState = { kind: 'top-item', itemIndex, position: 'above' };
        dropTargetRef.current = target;
        setDropTarget(target);
      } else if (yRatio > 0.85) {
        const target: DropTargetState = { kind: 'top-item', itemIndex, position: 'below' };
        dropTargetRef.current = target;
        setDropTarget(target);
      } else {
        const groupItem = trackItems.find(it => it.type === 'group' && it.group.id === group.id);
        const isGroupExpanded = !collapsedGroupIds.has(group.id);
        if (isGroupExpanded && groupItem && groupItem.type === 'group' && groupItem.sounds.length > 0 && yRatio < 0.5) {
          const target: DropTargetState = { kind: 'group-sound-slot', groupId: group.id, soundIndexInGroup: 0, position: 'above' };
          dropTargetRef.current = target;
          setDropTarget(target);
        } else {
          const target: DropTargetState = { kind: 'empty-group', groupId: group.id };
          dropTargetRef.current = target;
          setDropTarget(target);
        }
      }
    }
  };

  const handleContainerDragOver = (e: React.DragEvent) => {
    const dragged = draggedEntityRef.current;
    if (!dragged) return;

    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';

    if (trackItems.length > 0) {
      const target: DropTargetState = { kind: 'top-item', itemIndex: trackItems.length - 1, position: 'below' };
      dropTargetRef.current = target;
      setDropTarget(target);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();

    const dragged = draggedEntityRef.current;
    const target = dropTargetRef.current;

    draggedEntityRef.current = null;
    dropTargetRef.current = null;
    setDraggedEntity(null);
    setDropTarget(null);

    if (!dragged || !target) return;

    if (target.kind === 'group-sound') {
      if (dragged.type === 'sound' && dragged.soundId !== target.targetSoundId) {
        dispatch({
          type: 'GROUP_SOUNDS',
          payload: { sourceSoundId: dragged.soundId, targetSoundId: target.targetSoundId }
        });
      }
      return;
    }

    if (target.kind === 'group-sound-slot') {
      if (dragged.type === 'sound') {
        const insertIndex = target.position === 'below' ? target.soundIndexInGroup + 1 : target.soundIndexInGroup;
        dispatch({
          type: 'MOVE_SOUND_TO_GROUP',
          payload: { soundId: dragged.soundId, targetGroupId: target.groupId, insertIndex }
        });
      }
      return;
    }

    if (target.kind === 'empty-group') {
      if (dragged.type === 'sound') {
        const groupItem = trackItems.find(it => it.type === 'group' && it.group.id === target.groupId);
        const insertIndex = groupItem && groupItem.type === 'group' ? groupItem.sounds.length : 0;
        dispatch({
          type: 'MOVE_SOUND_TO_GROUP',
          payload: { soundId: dragged.soundId, targetGroupId: target.groupId, insertIndex }
        });
      }
      return;
    }

    if (target.kind === 'top-item') {
      const targetSlot = target.position === 'below' ? target.itemIndex + 1 : target.itemIndex;
      if (dragged.type === 'sound') {
        dispatch({
          type: 'MOVE_SOUND_TO_TOP_LEVEL',
          payload: { soundId: dragged.soundId, targetIndex: targetSlot }
        });
      } else if (dragged.type === 'group') {
        dispatch({
          type: 'REORDER_TOP_LEVEL_GROUP',
          payload: { groupId: dragged.groupId, targetIndex: targetSlot }
        });
      }
    }
  };

  const handleDragEnd = () => {
    draggedEntityRef.current = null;
    dropTargetRef.current = null;
    setDraggedEntity(null);
    setDropTarget(null);
  };

  useEffect(() => {
    if (currentTrack && state.currentTrackId !== currentTrack.id) {
                dispatch({ type: 'LOAD_TRACK', payload: currentTrack });
    }
  }, [currentTrack, dispatch, state.currentTrackId]);

              if (!currentTrack) return <NotFoundScreen type="Track" />;

  const addSound = () => {
                dispatch({ type: 'ADD_SOUND' });
  };

              return (
              <div
                className="app-container"
                onDragOver={handleContainerDragOver}
                onDrop={handleDrop}
              >
                <SectionTabs activeTab="library" />
                <div className="top-play-area">
                  <button
                    className="tracks-nav-btn"
                    onClick={() => navigate('/tracks')}
                    aria-label="Back to Tracks"
                  >
                    <img src={`${import.meta.env.BASE_URL}grid-icon.png`} alt="Back to tracks" className="grid-icon-img" />
                  </button>
                  <button
                    className="play-button"
                    onClick={togglePlay}
                    aria-label={state.isPlaying && state.playbackMode === 'track' ? "Pause" : "Play"}
                  >
                    {state.isPlaying && state.playbackMode === 'track' ? <PauseIcon /> : <PlayIcon />}
                  </button>
                  <RecordButton
                    name={currentTrack.name}
                    isPlaying={state.isPlaying && state.playbackMode === 'track'}
                    onEnsurePlaying={togglePlay}
                  />
                </div>

                <header className="track-header">
                  <input
                    type="text"
                    className="track-name-input"
                    value={currentTrack.name}
                    onChange={(e) => {
                      dispatch({ type: 'SET_TRACK_NAME', payload: e.target.value });
                    }}
                    onBlur={() => dispatch({ type: 'UPDATE_TRACK_META', payload: { name: currentTrack.name } })}
                    aria-label="Track Name"
                    placeholder="Name your track..."
                  />
                </header>

                <main
                  className="main-content"
                  onDragOver={handleContainerDragOver}
                  onDrop={handleDrop}
                >
                  <section className={`panel-group ${!isSettingsExpanded ? 'collapsed' : ''}`} style={{ marginBottom: '24px' }}>
                    <h2 className="panel-title" onClick={() => setIsSettingsExpanded(!isSettingsExpanded)} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0 }}>
                      TRACK SETTINGS
                      <div className="icon-btn" style={{ width: '20px', height: '20px', marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                        <ChevronRightIcon isExpanded={isSettingsExpanded} />
                      </div>
                    </h2>
                    {isSettingsExpanded && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '16px' }}>
                        <div className={`sub-panel ${!isTrackEffectsExpanded ? 'collapsed' : ''}`} style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px' }}>
                          <h3 className="panel-title" onClick={() => setIsTrackEffectsExpanded(!isTrackEffectsExpanded)} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0, cursor: 'pointer' }}>
                            TRACK EFFECTS
                            <div className="icon-btn" style={{ width: '20px', height: '20px', marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <ChevronRightIcon isExpanded={isTrackEffectsExpanded} />
                            </div>
                          </h3>
                          {isTrackEffectsExpanded && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '16px' }}>
                              <div className="control-row" style={{ marginTop: '0' }}>
                                <ControlLabel help="TRACK.Gain">Gain</ControlLabel>
                                <Slider
                                  min="-12" max="6" step="0.5"
                                  value={currentTrack?.gain ?? 0}
                                  onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { gain: parseFloat(e.target.value) } })}
                                  aria-label="Track gain"
                                  displayValue={(currentTrack?.gain ?? 0) > 0 ? `+${currentTrack?.gain} dB` : `${currentTrack?.gain ?? 0} dB`}
                                  formatValue={v => v > 0 ? `+${v} dB` : `${v} dB`}
                                />
                              </div>
                              <div className="control-row">
                                <ControlLabel help="TRACK.Transpose">Transpose</ControlLabel>
                                <Slider
                                  min="-12" max="12" step="1"
                                  value={currentTrack?.transpose ?? 0}
                                  onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { transpose: parseInt(e.target.value, 10) } })}
                                  aria-label="Transpose"
                                  displayValue={(currentTrack?.transpose ?? 0) > 0 ? `+${currentTrack?.transpose} st` : `${currentTrack?.transpose ?? 0} st`}
                                  formatValue={v => v > 0 ? `+${v} st` : `${v} st`}
                                />
                              </div>
                              <div className="control-row">
                                <ControlLabel help="TRACK.Spatialize">Spatialize</ControlLabel>
                                <Slider
                                  min="0" max="2" step="0.05"
                                  value={currentTrack?.spatialize ?? currentTrack?.stereoWidth ?? 1}
                                  onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { spatialize: parseFloat(e.target.value) } })}
                                  aria-label="Spatialize"
                                  displayValue={(currentTrack?.spatialize ?? currentTrack?.stereoWidth ?? 1) === 0 ? '0% (Mono)' : `${Math.round((currentTrack?.spatialize ?? currentTrack?.stereoWidth ?? 1) * 100)}%`}
                                  formatValue={v => v === 0 ? '0% (Mono)' : `${Math.round(v * 100)}%`}
                                />
                              </div>
                              <div className="control-row">
                                <ControlLabel help="TRACK.Glue">Glue</ControlLabel>
                                <Slider
                                  min="0" max="1" step="0.01"
                                  value={currentTrack?.glue ?? 0}
                                  onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { glue: parseFloat(e.target.value) } })}
                                  aria-label="Glue compressor"
                                  displayValue={(currentTrack?.glue ?? 0) === 0 ? 'Off' : formatPercentDisplay(currentTrack?.glue ?? 0)}
                                  formatValue={v => v === 0 ? 'Off' : formatPercentDisplay(v)}
                                />
                              </div>
                              <div className="control-row">
                                <ControlLabel help="TRACK.Fog">Fog</ControlLabel>
                                <Slider
                                  min="0" max="1" step="0.01"
                                  value={currentTrack?.fog ?? 0}
                                  onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { fog: parseFloat(e.target.value) } })}
                                  aria-label="Fog filter"
                                  displayValue={(currentTrack?.fog ?? 0) === 0 ? 'Off' : formatPercentDisplay(currentTrack?.fog ?? 0)}
                                  formatValue={v => v === 0 ? 'Off' : formatPercentDisplay(v)}
                                />
                              </div>
                              <div className="control-row">
                                <ControlLabel help="TRACK.Drift">Drift</ControlLabel>
                                <Slider
                                  min="0" max="1" step="0.01"
                                  value={currentTrack?.drift ?? 0}
                                  onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { drift: parseFloat(e.target.value) } })}
                                  aria-label="Tape drift"
                                  displayValue={(currentTrack?.drift ?? 0) === 0 ? 'Off' : formatPercentDisplay(currentTrack?.drift ?? 0)}
                                  formatValue={v => v === 0 ? 'Off' : formatPercentDisplay(v)}
                                />
                              </div>
                              <div className="control-row">
                                <ControlLabel help="TRACK.Fripp">Fripp</ControlLabel>
                                <Slider
                                  min="0" max="1" step="0.01"
                                  value={currentTrack?.fripp ?? 0}
                                  onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { fripp: parseFloat(e.target.value) } })}
                                  aria-label="Frippertronics tape loop"
                                  displayValue={(currentTrack?.fripp ?? 0) === 0 ? 'Off' : formatPercentDisplay(currentTrack?.fripp ?? 0)}
                                  formatValue={v => v === 0 ? 'Off' : formatPercentDisplay(v)}
                                />
                              </div>
                            </div>
                          )}
                        </div>

                        <div className={`sub-panel ${!isReverbExpanded ? 'collapsed' : ''}`} style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px' }}>
                          <h3 className="panel-title" onClick={() => setIsReverbExpanded(!isReverbExpanded)} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0, cursor: 'pointer' }}>
                            REVERB
                            <div className="icon-btn" style={{ width: '20px', height: '20px', marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <ChevronRightIcon isExpanded={isReverbExpanded} />
                            </div>
                          </h3>
                          {isReverbExpanded && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '16px' }}>
                              <div className="control-row" style={{ marginTop: '0' }}>
                                <ControlLabel help="TRACK.Reverb decay">Decay</ControlLabel>
                                <Slider
                                  min="0.5" max="20" step="0.1"
                                  value={currentTrack?.reverbDecay ?? 4}
                                  onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { reverbDecay: parseFloat(e.target.value) } })}
                                  aria-label="Reverb decay"
                                  displayValue={`${(currentTrack?.reverbDecay ?? 4).toFixed(1)}s`}
                                  formatValue={v => `${v.toFixed(1)}s`}
                                />
                              </div>
                              <div className="control-row">
                                <ControlLabel help="TRACK.Reverb pre-delay">Pre-delay</ControlLabel>
                                <Slider
                                  min="0" max="200" step="1"
                                  value={Math.round((currentTrack?.reverbPreDelay ?? 0.01) * 1000)}
                                  onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { reverbPreDelay: parseFloat(e.target.value) / 1000 } })}
                                  aria-label="Reverb pre-delay"
                                  displayValue={`${Math.round((currentTrack?.reverbPreDelay ?? 0.01) * 1000)}ms`}
                                  formatValue={v => `${Math.round(v)}ms`}
                                />
                              </div>
                              <div className="control-row">
                                <ControlLabel help="TRACK.Reverb low cut">Low cut</ControlLabel>
                                <Slider
                                  min="20" max="1000" step="10"
                                  value={currentTrack?.reverbLowCut ?? 20}
                                  onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { reverbLowCut: parseFloat(e.target.value) } })}
                                  aria-label="Reverb low cut"
                                  displayValue={(currentTrack?.reverbLowCut ?? 20) <= 20 ? 'Off' : `${Math.round(currentTrack?.reverbLowCut ?? 20)} Hz`}
                                  formatValue={v => v <= 20 ? 'Off' : `${Math.round(v)} Hz`}
                                />
                              </div>
                              <div className="control-row">
                                <ControlLabel help="TRACK.Reverb high cut">High cut</ControlLabel>
                                <Slider
                                  min="1000" max="20000" step="100"
                                  value={currentTrack?.reverbHighCut ?? 20000}
                                  onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { reverbHighCut: parseFloat(e.target.value) } })}
                                  aria-label="Reverb high cut"
                                  displayValue={(currentTrack?.reverbHighCut ?? 20000) >= 20000 ? 'Off' : `${((currentTrack?.reverbHighCut ?? 20000) / 1000).toFixed(1)} kHz`}
                                  formatValue={v => v >= 20000 ? 'Off' : `${(v / 1000).toFixed(1)} kHz`}
                                />
                              </div>
                            </div>
                          )}
                        </div>

                        <div className={`sub-panel ${!isGranulatorExpanded ? 'collapsed' : ''}`} style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px' }}>
                          <h3 className="panel-title" onClick={() => setIsGranulatorExpanded(!isGranulatorExpanded)} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0, cursor: 'pointer' }}>
                            GRANULATOR
                            <div className="icon-btn" style={{ width: '20px', height: '20px', marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <ChevronRightIcon isExpanded={isGranulatorExpanded} />
                            </div>
                          </h3>
                          {isGranulatorExpanded && (() => {
                            const gran = getTrackGranulatorParams(currentTrack);
                            return (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '16px' }}>
                                <div className="control-row" style={{ marginTop: '0' }}>
                                  <ControlLabel help="TRACK.Granulator grain size">Grain size</ControlLabel>
                                  <Slider
                                    min="0.02" max="2" step="0.01"
                                    value={gran.grainSize}
                                    onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { granulatorGrainSize: parseFloat(e.target.value) } })}
                                    aria-label="Granulator grain size"
                                    displayValue={gran.grainSize < 1 ? `${Math.round(gran.grainSize * 1000)}ms` : `${gran.grainSize.toFixed(2)}s`}
                                    formatValue={v => v < 1 ? `${Math.round(v * 1000)}ms` : `${v.toFixed(2)}s`}
                                  />
                                </div>
                                <div className="control-row">
                                  <ControlLabel help="TRACK.Granulator density">Density</ControlLabel>
                                  <Slider
                                    min="0" max="1" step="0.01"
                                    value={gran.density}
                                    onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { granulatorDensity: parseFloat(e.target.value) } })}
                                    aria-label="Granulator density"
                                    displayValue={formatPercentDisplay(gran.density)}
                                    formatValue={formatPercentDisplay}
                                  />
                                </div>
                                <div className="control-row">
                                  <ControlLabel help="TRACK.Granulator spray">Spray</ControlLabel>
                                  <Slider
                                    min="0" max="1" step="0.01"
                                    value={gran.spray}
                                    onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { granulatorSpray: parseFloat(e.target.value) } })}
                                    aria-label="Granulator spray"
                                    displayValue={formatPercentDisplay(gran.spray)}
                                    formatValue={formatPercentDisplay}
                                  />
                                </div>
                                <div className="control-row">
                                  <ControlLabel help="TRACK.Granulator pitch">Pitch</ControlLabel>
                                  <Slider
                                    min="-24" max="24" step="1"
                                    value={gran.pitch}
                                    onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { granulatorPitch: parseInt(e.target.value, 10) } })}
                                    aria-label="Granulator pitch"
                                    displayValue={gran.pitch > 0 ? `+${gran.pitch} st` : `${gran.pitch} st`}
                                    formatValue={v => v > 0 ? `+${v} st` : `${v} st`}
                                  />
                                </div>
                                <div className="control-row">
                                  <ControlLabel help="TRACK.Granulator shimmer">Shimmer</ControlLabel>
                                  <Slider
                                    min="0" max="1" step="0.01"
                                    value={gran.shimmer}
                                    onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { granulatorShimmer: parseFloat(e.target.value) } })}
                                    aria-label="Granulator shimmer"
                                    displayValue={gran.shimmer === 0 ? 'Off' : formatPercentDisplay(gran.shimmer)}
                                    formatValue={v => v === 0 ? 'Off' : formatPercentDisplay(v)}
                                  />
                                </div>
                                <div className="control-row">
                                  <ControlLabel help="TRACK.Granulator reverse">Reverse</ControlLabel>
                                  <Slider
                                    min="0" max="1" step="0.01"
                                    value={gran.reverse}
                                    onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { granulatorReverse: parseFloat(e.target.value) } })}
                                    aria-label="Granulator reverse"
                                    displayValue={gran.reverse === 0 ? 'Off' : formatPercentDisplay(gran.reverse)}
                                    formatValue={v => v === 0 ? 'Off' : formatPercentDisplay(v)}
                                  />
                                </div>
                                <div className="control-row">
                                  <ControlLabel help="TRACK.Granulator feedback">Feedback</ControlLabel>
                                  <Slider
                                    min="0" max="0.9" step="0.01"
                                    value={gran.feedback}
                                    onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { granulatorFeedback: parseFloat(e.target.value) } })}
                                    aria-label="Granulator feedback"
                                    displayValue={formatPercentDisplay(gran.feedback)}
                                    formatValue={formatPercentDisplay}
                                  />
                                </div>
                                <div className="control-row">
                                  <ControlLabel help="TRACK.Granulator freeze">Freeze</ControlLabel>
                                  <button
                                    className={`color-btn ${gran.freeze ? 'active' : ''}`}
                                    onClick={() => dispatch({ type: 'UPDATE_TRACK_META', payload: { granulatorFreeze: !gran.freeze } })}
                                    aria-pressed={gran.freeze}
                                    aria-label="Granulator freeze"
                                  >
                                    {gran.freeze ? 'Frozen' : 'Off'}
                                  </button>
                                </div>
                              </div>
                            );
                          })()}
                        </div>

                        <div className={`sub-panel ${!isGroupSettingsExpanded ? 'collapsed' : ''}`} style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px' }}>
                          <h3 className="panel-title" onClick={() => setIsGroupSettingsExpanded(!isGroupSettingsExpanded)} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0, cursor: 'pointer' }}>
                            GROUPS
                            <div className="icon-btn" style={{ width: '20px', height: '20px', marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <ChevronRightIcon isExpanded={isGroupSettingsExpanded} />
                            </div>
                          </h3>
                          {isGroupSettingsExpanded && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '16px' }}>
                              <div className="control-row" style={{ marginTop: 0 }}>
                                <ControlLabel help="TRACK.GroupPlay">Play</ControlLabel>
                                <div className="segmented-control" style={{ marginTop: 0 }}>
                                  <button
                                    className={`segment-btn ${(currentTrack?.groupPlayMode ?? 'all') === 'all' ? 'active' : ''}`}
                                    onClick={() => dispatch({ type: 'UPDATE_TRACK_META', payload: { groupPlayMode: 'all' } })}
                                  >
                                    All
                                  </button>
                                  <button
                                    className={`segment-btn ${(currentTrack?.groupPlayMode ?? 'all') === 'random' ? 'active' : ''}`}
                                    onClick={() => dispatch({ type: 'UPDATE_TRACK_META', payload: { groupPlayMode: 'random' } })}
                                  >
                                    Random
                                  </button>
                                  <button
                                    className={`segment-btn ${(currentTrack?.groupPlayMode ?? 'all') === 'sequence' ? 'active' : ''}`}
                                    onClick={() => dispatch({ type: 'UPDATE_TRACK_META', payload: { groupPlayMode: 'sequence' } })}
                                  >
                                    Seq<span className="hide-on-mobile">uence</span>
                                  </button>
                                </div>
                              </div>
                              <CollapsibleControls isOpen={(currentTrack?.groupPlayMode ?? 'all') !== 'all'} inGap>
                                <div className="control-row">
                                  <ControlLabel help="TRACK.GroupSwitch">Switch</ControlLabel>
                                  <Slider
                                    min="0"
                                    max="1"
                                    step="0.01"
                                    value={currentTrack?.groupSwitchProbability ?? 0}
                                    onChange={e => dispatch({ type: 'UPDATE_TRACK_META', payload: { groupSwitchProbability: parseFloat(e.target.value) } })}
                                    aria-label="Track Group Switch"
                                    displayValue={formatPercentDisplay(currentTrack?.groupSwitchProbability ?? 0)}
                                    formatValue={formatPercentDisplay}
                                  />
                                </div>
                              </CollapsibleControls>
                            </div>
                          )}
                        </div>

                        <div className={`sub-panel ${!isInfoExpanded ? 'collapsed' : ''}`} style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px' }}>
                          <h3 className="panel-title" onClick={() => setIsInfoExpanded(!isInfoExpanded)} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0, cursor: 'pointer' }}>
                            TRACK INFO
                            <div className="icon-btn" style={{ width: '20px', height: '20px', marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                              <ChevronRightIcon isExpanded={isInfoExpanded} />
                            </div>
                          </h3>
                          {isInfoExpanded && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '16px' }}>
                              <div className="control-row" style={{ marginTop: '0' }}>
                                <ControlLabel help="TRACK.Author">Author</ControlLabel>
                                <div className="slider-wrapper">
                                  <input
                                    type="text"
                                    style={{
                                      width: '100%', height: '36px', backgroundColor: '#111111', border: '1px solid transparent',
                                      borderRadius: '16px', color: 'var(--text-primary)', fontSize: '0.95rem', fontWeight: 500,
                                      padding: '0 14px', textAlign: 'left', transition: 'all 0.2s ease', boxSizing: 'border-box',
                                      fontFamily: 'inherit'
                                    }}
                                    value={currentTrack?.author || ''}
                                    onChange={(e) => dispatch({ type: 'UPDATE_TRACK_META', payload: { author: e.target.value } })}
                                    placeholder=""
                                    aria-label="Track Author"
                                  />
                                </div>
                              </div>
                              <div className="control-row">
                                <ControlLabel help="TRACK.AI">AI</ControlLabel>
                                <div className="segmented-control" style={{ marginTop: 0 }}>
                                  <button
                                    className={`segment-btn ${(currentTrack?.ai ?? 'none') === 'none' ? 'active' : ''}`}
                                    onClick={() => dispatch({ type: 'UPDATE_TRACK_META', payload: { ai: 'none' } })}
                                  >
                                    None
                                  </button>
                                  <button
                                    className={`segment-btn ${(currentTrack?.ai ?? 'none') === 'some' ? 'active' : ''}`}
                                    onClick={() => dispatch({ type: 'UPDATE_TRACK_META', payload: { ai: 'some' } })}
                                  >
                                    Some
                                  </button>
                                  <button
                                    className={`segment-btn ${(currentTrack?.ai ?? 'none') === 'all' ? 'active' : ''}`}
                                    onClick={() => dispatch({ type: 'UPDATE_TRACK_META', payload: { ai: 'all' } })}
                                  >
                                    All
                                  </button>
                                </div>
                              </div>
                              <div className="control-row" style={{ alignItems: 'flex-start' }}>
                                <ControlLabel help="TRACK.Notes" style={{ paddingTop: '10px' }}>Notes</ControlLabel>
                                <div className="slider-wrapper">
                                  <textarea
                                    style={{
                                      width: '100%', backgroundColor: '#111111', border: '1px solid transparent', borderRadius: '16px',
                                      color: 'var(--text-primary)', fontSize: '0.95rem', fontWeight: 500, padding: '10px 14px',
                                      textAlign: 'left', minHeight: '120px', resize: 'vertical', lineHeight: '1.5',
                                      transition: 'all 0.2s ease', boxSizing: 'border-box', fontFamily: 'inherit'
                                    }}
                                    value={currentTrack?.notes || ''}
                                    onChange={(e) => dispatch({ type: 'UPDATE_TRACK_META', payload: { notes: e.target.value } })}
                                    placeholder=""
                                    aria-label="Track Notes"
                                  />
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </section>

                  <div
                    ref={containerRef}
                    className="sounds-list-container"
                    onDragOver={handleContainerDragOver}
                    onDrop={handleDrop}
                  >
                    {trackItems.map((item, itemIndex) => {
                      if (item.type === 'sound') {
                        const sound = item.sound;
                        const isGroupTarget = dropTarget?.kind === 'group-sound' && dropTarget.targetSoundId === sound.id;
                        const isAbove = dropTarget?.kind === 'top-item' && dropTarget.itemIndex === itemIndex && dropTarget.position === 'above';
                        const isBelow = dropTarget?.kind === 'top-item' && dropTarget.itemIndex === itemIndex && dropTarget.position === 'below';
                        const dropPosition: 'above' | 'below' | null = isAbove ? 'above' : (isBelow ? 'below' : null);
                        const isDragging = draggedEntity?.type === 'sound' && draggedEntity.soundId === sound.id;

                        return (
                          <SoundPanel
                            key={sound.id}
                            sound={sound}
                            index={itemIndex}
                            isDragging={isDragging}
                            dropPosition={dropPosition}
                            isGroupTarget={isGroupTarget}
                            onDragStart={(e) => onSoundDragStart(e, sound)}
                            onDragOver={(e) => handleStandaloneSoundDragOver(e, sound, itemIndex)}
                            onDrop={handleDrop}
                            onDragEnd={handleDragEnd}
                          />
                        );
                      } else {
                        const group = item.group;
                        const isGroupExpanded = !collapsedGroupIds.has(group.id);
                        const isAbove = dropTarget?.kind === 'top-item' && dropTarget.itemIndex === itemIndex && dropTarget.position === 'above';
                        const isBelow = dropTarget?.kind === 'top-item' && dropTarget.itemIndex === itemIndex && dropTarget.position === 'below';
                        const dropPosition: 'above' | 'below' | null = isAbove ? 'above' : (isBelow ? 'below' : null);
                        const isDragging = draggedEntity?.type === 'group' && draggedEntity.groupId === group.id;
                        const isTrackPlaying = state.isPlaying && state.playbackMode === 'track';
                        const isTrackGroupActive = !currentTrack?.groupPlayMode || currentTrack.groupPlayMode === 'all' || state.activeTrackGroupId === group.id;
                        const isGroupStandby = isTrackPlaying && !group.isMuted && !isTrackGroupActive;

                        return (
                          <SoundGroupPanel
                            key={group.id}
                            group={group}
                            sounds={item.sounds}
                            isExpanded={isGroupExpanded}
                            isStandby={isGroupStandby}
                            onToggleExpand={() => toggleGroupCollapse(group.id)}
                            onUngroup={() => dispatch({ type: 'UNGROUP_SOUNDS', payload: group.id })}
                            onToggleMute={() => dispatch({ type: 'TOGGLE_MUTE_SOUND_GROUP', payload: group.id })}
                            onUpdateGroup={(updates) => dispatch({ type: 'UPDATE_SOUND_GROUP', payload: { groupId: group.id, updates } })}
                            isDragging={isDragging}
                            dropPosition={dropPosition}
                            onGroupDragStart={(e) => onGroupDragStart(e, group)}
                            onGroupDragOver={(e) => handleGroupPanelDragOver(e, group, itemIndex)}
                            onGroupDrop={handleDrop}
                            onGroupDragEnd={handleDragEnd}
                          >
                            {item.sounds.map((sound, sIdx) => {
                              const isSoundAbove = dropTarget?.kind === 'group-sound-slot' && dropTarget.groupId === group.id && dropTarget.soundIndexInGroup === sIdx && dropTarget.position === 'above';
                              const isSoundBelow = dropTarget?.kind === 'group-sound-slot' && dropTarget.groupId === group.id && dropTarget.soundIndexInGroup === sIdx && dropTarget.position === 'below';
                              const soundDropPosition: 'above' | 'below' | null = isSoundAbove ? 'above' : (isSoundBelow ? 'below' : null);
                              const isSoundDragging = draggedEntity?.type === 'sound' && draggedEntity.soundId === sound.id;

                              return (
                                <SoundPanel
                                  key={sound.id}
                                  sound={sound}
                                  index={sIdx}
                                  isDragging={isSoundDragging}
                                  dropPosition={soundDropPosition}
                                  isGroupTarget={false}
                                  onDragStart={(e) => onSoundDragStart(e, sound)}
                                  onDragOver={(e) => handleGroupSoundDragOver(e, sound, group.id, sIdx)}
                                  onDrop={handleDrop}
                                  onDragEnd={handleDragEnd}
                                />
                              );
                            })}
                          </SoundGroupPanel>
                        );
                      }
                    })}
                  </div>

                  <div className="add-noise-container">
                    <button className="add-noise-btn" onClick={addSound}>Add a sound</button>
                    <div className="detail-actions-row">
                      <button
                        type="button"
                        className="detail-action-btn"
                        onClick={() => setIsEmbedOpen(true)}
                      >
                        <EmbedIcon />
                        <span>Embed</span>
                      </button>
                      <button
                        type="button"
                        className="detail-action-btn"
                        onClick={() => exportTrackJson(currentTrack)}
                      >
                        <ExportIcon />
                        <span>Export</span>
                      </button>
                      <button
                        type="button"
                        className="detail-action-btn"
                        onClick={() => {
                          dispatch({ type: 'DUPLICATE_TRACK', payload: currentTrack.id });
                          dispatch({ type: 'SET_TOAST', payload: 'Track duplicated' });
                        }}
                      >
                        <DuplicateIcon />
                        <span>Duplicate</span>
                      </button>
                      <button
                        type="button"
                        className="detail-action-btn destructive"
                        onClick={() => {
                          dispatch({ type: 'DELETE_TRACK', payload: currentTrack.id });
                          navigate('/tracks', { replace: true });
                        }}
                      >
                        <TrashIcon />
                        <span>Delete</span>
                      </button>
                    </div>
                  </div>

                  <img src={`${import.meta.env.BASE_URL}doom-logo.png`} alt="Doom Loop Logo" className="doom-logo-img" />
                </main>
                <EmbedModal
                  isOpen={isEmbedOpen}
                  onClose={() => setIsEmbedOpen(false)}
                  onCopied={() => dispatch({ type: 'SET_TOAST', payload: 'Embed code copied' })}
                  kind="track"
                  track={currentTrack}
                  communityTracks={state.communityTracks}
                  communityMixes={state.communityMixes}
                />
              </div>
              );
}

function SectionTabs({ activeTab }: { activeTab: 'library' | 'community' }) {
  const { state } = useAppState();
  const navigate = useNavigate();

  return (
    <nav className="section-tabs" role="tablist" aria-label="Primary sections">
      <button
        role="tab"
        aria-selected={activeTab === 'library'}
        className={`section-tab ${activeTab === 'library' ? 'active' : ''}`}
        onClick={() => navigate(state.listMode === 'mixes' ? '/mixes' : '/tracks')}
      >
        Library
      </button>
      <button
        role="tab"
        aria-selected={activeTab === 'community'}
        className={`section-tab ${activeTab === 'community' ? 'active' : ''}`}
        onClick={() => navigate('/community/mixes')}
      >
        Community
      </button>
    </nav>
  );
}

              function ListScreen({listMode}: {listMode: 'tracks' | 'mixes' }) {
  const {state, dispatch} = useAppState();
              const navigate = useNavigate();
              const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (state.listMode !== listMode) {
                  dispatch({ type: 'SET_LIST_MODE', payload: listMode });
    }
  }, [listMode, state.listMode, dispatch]);

  const handleListTogglePlay = async (e: React.MouseEvent, track: TrackState) => {
                  e.stopPropagation();
                await audioManager.initialize();

                const isTrackPlaying = state.isPlaying && state.playbackMode === 'track' && state.currentTrackId === track.id;
                if (isTrackPlaying) {
                  dispatch({ type: 'TOGGLE_PLAY' });
    } else {
                  dispatch({ type: 'LOAD_AND_PLAY_TRACK', payload: track });
    }
  };

  const handleMixListTogglePlay = async (e: React.MouseEvent, mix: MixState) => {
                  e.stopPropagation();
                await audioManager.initialize();

                const isMixPlaying = state.isPlaying && state.playbackMode === 'mix' && state.currentMixId === mix.id;
                if (isMixPlaying) {
                  dispatch({ type: 'TOGGLE_PLAY' });
    } else {
                  dispatch({ type: 'LOAD_AND_PLAY_MIX', payload: mix.id });
    }
  };

  const handleCreateNewTrack = () => {
                  dispatch({ type: 'CREATE_TRACK' });
  }

  const handleCreateNewMix = () => {
                  dispatch({ type: 'CREATE_MIX' });
  }

  const handleImportClick = () => {
    if (fileInputRef.current) {
                  fileInputRef.current.click();
    }
  };

                const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
                  if (!file) return;

                  const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const json = JSON.parse(event.target?.result as string);
                  if (json.type === 'doom-loop-mix' && json.mix) {
                    dispatch({ type: 'IMPORT_MIX', payload: { mix: json.mix, tracks: json.tracks || [] } });
        } else {
                    dispatch({ type: 'IMPORT_TRACK', payload: json });
        }
      } catch (err) {
                    console.error("Invalid JSON file", err);
                  dispatch({type: 'SET_TOAST', payload: "Invalid file." });
      }
    };
                  reader.readAsText(file);
                  e.target.value = '';
  };

  const handleExportTrack = (e: React.MouseEvent | undefined, track: TrackState) => {
    e?.stopPropagation();
    exportTrackJson(track);
  };

  const handleExportMix = (e: React.MouseEvent | undefined, mix: MixState) => {
    e?.stopPropagation();
    exportMixJson(mix, state.savedTracks);
  };

  const isLibraryEmpty = state.savedTracks.length === 0 && state.savedMixes.length === 0;
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    setSearchQuery('');
  }, [listMode]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredTracks = normalizedQuery
    ? state.savedTracks.filter(t =>
      (t.name || '').toLowerCase().includes(normalizedQuery) ||
      (t.author || '').toLowerCase().includes(normalizedQuery)
    )
    : state.savedTracks;
  const filteredMixes = normalizedQuery
    ? state.savedMixes.filter(m =>
      (m.name || '').toLowerCase().includes(normalizedQuery) ||
      (m.author || '').toLowerCase().includes(normalizedQuery)
    )
    : state.savedMixes;

                  return (
                  <div className="app-container load-screen">
                    <SectionTabs activeTab="library" />
                    <img src={`${import.meta.env.BASE_URL}doom-logo.png`} alt="Doom Loop Logo" className="doom-logo-img" />

                    {isLibraryEmpty ? (
                      <main className="main-content">
                        <section className="welcome-panel">
                          <h1 className="welcome-title">Welcome to Doom Loop</h1>
                          <p className="welcome-subtitle">
                            Build evolving ambient tracks in your browser.
                          </p>
                          <div className="welcome-actions">
                            <button className="create-track-btn" onClick={handleCreateNewTrack}>
                              Create new track
                            </button>
                            <button className="welcome-secondary-btn" onClick={() => navigate('/community/mixes')}>
                              Browse community mixes
                            </button>
                          </div>
                          <div className="welcome-links">
                            <button type="button" className="detail-action-btn" onClick={() => navigate('/about')}>
                              Read the docs
                            </button>
                            <button type="button" className="detail-action-btn" onClick={handleImportClick}>
                              Import an existing track or mix
                            </button>
                          </div>
                          <input
                            type="file"
                            accept=".json"
                            style={{ display: 'none' }}
                            ref={fileInputRef}
                            onChange={handleFileChange}
                          />
                        </section>
                      </main>
                    ) : (
                      <>
                    <div className="segmented-control">
                      <button
                        className={`segment-btn ${listMode === 'tracks' ? 'active' : ''}`}
                        onClick={() => navigate('/tracks')}
                      >
                        Tracks
                      </button>
                      <button
                        className={`segment-btn ${listMode === 'mixes' ? 'active' : ''}`}
                        onClick={() => navigate('/mixes')}
                      >
                        Mixes
                      </button>
                    </div>

                    <div className="quick-create-panel">
                      <div className="list-search-wrapper">
                        <input
                          type="text"
                          className="list-search-input"
                          value={searchQuery}
                          onChange={e => setSearchQuery(e.target.value)}
                          placeholder={listMode === 'tracks'
                            ? `Search ${state.savedTracks.length} ${state.savedTracks.length === 1 ? 'track' : 'tracks'}`
                            : `Search ${state.savedMixes.length} ${state.savedMixes.length === 1 ? 'mix' : 'mixes'}`
                          }
                          aria-label={listMode === 'tracks' ? 'Search tracks' : 'Search mixes'}
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            className="list-search-clear"
                            onClick={() => setSearchQuery('')}
                            aria-label="Clear search"
                          >
                            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
                              <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
                              <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
                            </svg>
                          </button>
                        )}
                      </div>
                      <button
                        className="quick-create-btn"
                        onClick={listMode === 'tracks' ? handleCreateNewTrack : handleCreateNewMix}
                      >
                        {listMode === 'tracks' ? 'Create new track' : 'Create new mix'}
                      </button>
                    </div>

                    <main className="main-content">
                      {listMode === 'tracks' ? (
                        <>
                          <div className="track-list">
                            {state.savedTracks.length === 0 ? (
                              <p className="empty-state">No saved tracks yet.</p>
                            ) : filteredTracks.length === 0 ? (
                              <p className="empty-state">No tracks matching &ldquo;{searchQuery.trim()}&rdquo;.</p>
                            ) : (
                              filteredTracks.map(track => {
                                const isTrackPlaying = state.isPlaying && state.playbackMode === 'track' && state.currentTrackId === track.id;
                                const byline = formatTrackByline(track);
                                return (
                                  <div key={track.id} className="track-list-item" onClick={() => navigate(`/tracks/${track.id}`)}>
                                    <div className="track-list-item-main">
                                      <button
                                        className={`track-play-btn ${isTrackPlaying ? 'active' : ''}`}
                                        onClick={(e) => handleListTogglePlay(e, track)}
                                        aria-label={isTrackPlaying ? "Pause Track" : "Play Track"}
                                      >
                                        <div className="track-play-icon-circle">
                                          {isTrackPlaying ? <PauseIcon /> : <PlayIcon />}
                                        </div>
                                      </button>
                                      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                                        <span className="track-item-name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{track.name}</span>
                                        {byline && (
                                          <span style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', opacity: 0.8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                            {byline}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    <div className="track-list-item-actions desktop-actions">
                                      <button className="icon-btn" data-tooltip="Export" onClick={(e) => handleExportTrack(e, track)} aria-label="Export Track">
                                        <ExportIcon />
                                      </button>
                                      <button className="icon-btn" data-tooltip="Duplicate" onClick={(e) => { e.stopPropagation(); dispatch({ type: 'DUPLICATE_TRACK', payload: track.id }); }} aria-label="Duplicate Track">
                                        <DuplicateIcon />
                                      </button>
                                      <button className="icon-btn delete-btn" data-tooltip="Delete" onClick={(e) => { e.stopPropagation(); dispatch({ type: 'DELETE_TRACK', payload: track.id }); }} aria-label="Delete Track">
                                        <TrashIcon />
                                      </button>
                                    </div>
                                    <MobileActionMenu
                                      title={track.name}
                                      ariaLabel="Track actions"
                                      items={[
                                        {
                                          label: 'Export track',
                                          icon: <ExportIcon />,
                                          onClick: () => handleExportTrack(undefined, track),
                                        },
                                        {
                                          label: 'Duplicate track',
                                          icon: <DuplicateIcon />,
                                          onClick: () => dispatch({ type: 'DUPLICATE_TRACK', payload: track.id }),
                                        },
                                        {
                                          label: 'Delete track',
                                          icon: <TrashIcon />,
                                          onClick: () => dispatch({ type: 'DELETE_TRACK', payload: track.id }),
                                          destructive: true,
                                        },
                                      ]}
                                    />
                                  </div>
                                );
                              })
                            )}
                          </div>
                          <div className="create-track-container">
                            <button className="create-track-btn" onClick={handleCreateNewTrack}>Create new track</button>
                            <div className="detail-actions-row">
                              <button type="button" className="detail-action-btn" onClick={handleImportClick}>Import track</button>
                              <button type="button" className="detail-action-btn" onClick={() => navigate('/community/mixes')}>Browse community mixes</button>
                            </div>
                            <input
                              type="file"
                              accept=".json"
                              style={{ display: 'none' }}
                              ref={fileInputRef}
                              onChange={handleFileChange}
                            />
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="track-list">
                            {state.savedMixes.length === 0 ? (
                              <p className="empty-state">No saved mixes yet.</p>
                            ) : filteredMixes.length === 0 ? (
                              <p className="empty-state">No mixes matching &ldquo;{searchQuery.trim()}&rdquo;.</p>
                            ) : (
                              filteredMixes.map(mix => {
                                const isMixPlaying = state.isPlaying && state.playbackMode === 'mix' && state.currentMixId === mix.id;

                                const isStopAfterActive = mix.shuffle && !mix.repeat && mix.stopAfter !== undefined && mix.stopAfter < mix.items.length;
                                const effectiveStopAfter = isStopAfterActive ? Math.max(1, Math.min(mix.stopAfter!, mix.items.length)) : mix.items.length;
                                const effectiveCrossFadeMin = Math.min(mix.crossFadeMinutes, getMaxCrossFadeMinutes(mix));
                                let totalLengthMin = mix.lengthMinutes + (mix.items.length > 1 ? (mix.items.length - 1) * effectiveCrossFadeMin : 0);
                                if (isStopAfterActive) {
                                  if (mixPlayer.currentMixId === mix.id && mixPlayer.mixDurationSec > 0) {
                                    totalLengthMin = mixPlayer.mixDurationSec / 60;
                                  } else {
                                    const N = mix.items.length;
                                    const crossfadeSec = effectiveCrossFadeMin * 60;
                                    const totalLengthSec = mix.lengthMinutes * 60;
                                    const fullTargetDuration = totalLengthSec + (N > 1 ? (N - 1) * crossfadeSec : 0);
                                    const avgItemSec = fullTargetDuration / N;
                                    const estSec = effectiveStopAfter * avgItemSec - (effectiveStopAfter > 1 ? (effectiveStopAfter - 1) * crossfadeSec : 0);
                                    totalLengthMin = estSec / 60;
                                  }
                                }

                                return (
                                  <div key={mix.id} className="track-list-item" onClick={() => navigate(`/mixes/${mix.id}`)}>
                                    <div className="track-list-item-main">
                                      <button
                                        className={`track-play-btn ${isMixPlaying ? 'active' : ''}`}
                                        onClick={(e) => handleMixListTogglePlay(e, mix)}
                                        aria-label={isMixPlaying ? "Pause Mix" : "Play Mix"}
                                      >
                                        <div className="track-play-icon-circle">
                                          {isMixPlaying ? <PauseIcon /> : <PlayIcon />}
                                        </div>
                                      </button>
                                      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                                        <span className="track-item-name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{mix.name}</span>
                                        {mix.items.length > 0 && (
                                          <span style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', opacity: 0.8, fontVariantNumeric: 'tabular-nums', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                            {isStopAfterActive && effectiveStopAfter < mix.items.length
                                              ? `${effectiveStopAfter} of ${mix.items.length} tracks`
                                              : `${mix.items.length} track${mix.items.length !== 1 ? 's' : ''}`} &middot; {formatLengthFullWords(totalLengthMin)}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    <div className="track-list-item-actions desktop-actions">
                                      <button className="icon-btn" data-tooltip="Export" onClick={(e) => handleExportMix(e, mix)} aria-label="Export Mix">
                                        <ExportIcon />
                                      </button>
                                      <button className="icon-btn" data-tooltip="Duplicate" onClick={(e) => { e.stopPropagation(); dispatch({ type: 'DUPLICATE_MIX', payload: mix.id }); }} aria-label="Duplicate Mix">
                                        <DuplicateIcon />
                                      </button>
                                      <button className="icon-btn delete-btn" data-tooltip="Delete" onClick={(e) => { e.stopPropagation(); dispatch({ type: 'DELETE_MIX', payload: mix.id }); }} aria-label="Delete Mix">
                                        <TrashIcon />
                                      </button>
                                    </div>
                                    <MobileActionMenu
                                      title={mix.name}
                                      ariaLabel="Mix actions"
                                      items={[
                                        {
                                          label: 'Export mix',
                                          icon: <ExportIcon />,
                                          onClick: () => handleExportMix(undefined, mix),
                                        },
                                        {
                                          label: 'Duplicate mix',
                                          icon: <DuplicateIcon />,
                                          onClick: () => dispatch({ type: 'DUPLICATE_MIX', payload: mix.id }),
                                        },
                                        {
                                          label: 'Delete mix',
                                          icon: <TrashIcon />,
                                          onClick: () => dispatch({ type: 'DELETE_MIX', payload: mix.id }),
                                          destructive: true,
                                        },
                                      ]}
                                    />
                                    <PlaybackProgressBar visible={isMixPlaying} />
                                  </div>
                                );
                              })
                            )}
                          </div>
                          <div className="create-track-container">
                            <button className="create-track-btn" onClick={handleCreateNewMix}>Create new mix</button>
                            <div className="detail-actions-row">
                              <button type="button" className="detail-action-btn" onClick={handleImportClick}>Import mix</button>
                              <button type="button" className="detail-action-btn" onClick={() => navigate('/community/mixes')}>Browse community mixes</button>
                            </div>
                            <input
                              type="file"
                              accept=".json"
                              style={{ display: 'none' }}
                              ref={fileInputRef}
                              onChange={handleFileChange}
                            />
                          </div>
                        </>
                      )}
                    </main>
                      </>
                    )}
                  </div>
                  );
}



                  function CommunityListScreen({listMode}: {listMode: 'tracks' | 'mixes' }) {
  const {state, dispatch} = useAppState();
                  const navigate = useNavigate();
                  const [isSubmitOpen, setIsSubmitOpen] = useState(false);
                  const [selectedItemToSubmit, setSelectedItemToSubmit] = useState<string | null>(null);
                  const [searchQuery, setSearchQuery] = useState('');

                  useEffect(() => {
                    setSearchQuery('');
                  }, [listMode]);

  const handleSubmitTrack = () => {
    if (!selectedItemToSubmit) return;
    const track = state.savedTracks.find(t => t.id === selectedItemToSubmit);
                  if (!track) return;

                  const {id, name, author, notes, ...rest } = track;
                  const ordered = {id, name, author: author || '', notes: notes || '', ...rest };
                  const jsonStr = JSON.stringify(ordered, null, 2);

                  navigator.clipboard.writeText(jsonStr)
      .then(() => {
                    dispatch({ type: 'SET_TOAST', payload: "Track copied to clipboard! Please paste into the issue body." });
      })
      .catch(err => console.error("Clipboard failed", err));

                  const title = encodeURIComponent(`Track Submission: ${track.name}`);
                  const body = encodeURIComponent(`Please review my track submission!\n\n*(Your track JSON has been copied to your clipboard. Please paste it below!)*\n\n\`\`\`json\n[ PASTE JSON HERE ]\n\`\`\``);
                  const issueUrl = `https://github.com/timpaul/doom-loop/issues/new?title=${title}&body=${body}`;
                  window.open(issueUrl, '_blank');

                  setIsSubmitOpen(false);
                  setSelectedItemToSubmit(null);
  };

  const handleSubmitMix = () => {
    if (!selectedItemToSubmit) return;
    const mix = state.savedMixes.find(m => m.id === selectedItemToSubmit);
                  if (!mix) return;

    const trackIdsInMix = new Set(mix.items.map(item => item.trackId));
    const bundledTracks = state.savedTracks.filter(track => trackIdsInMix.has(track.id));
                  const payload = {type: 'doom-loop-mix', mix, tracks: bundledTracks };
                  const jsonStr = JSON.stringify(payload, null, 2);

                  navigator.clipboard.writeText(jsonStr)
      .then(() => {
                    dispatch({ type: 'SET_TOAST', payload: "Mix copied to clipboard! Please paste into the issue body." });
      })
      .catch(err => console.error("Clipboard failed", err));

                  const title = encodeURIComponent(`Mix Submission: ${mix.name}`);
                  const body = encodeURIComponent(`Please review my mix submission!\n\n*(Your mix JSON has been copied to your clipboard. Please paste it below!)*\n\n\`\`\`json\n[ PASTE JSON HERE ]\n\`\`\``);
                  const issueUrl = `https://github.com/timpaul/doom-loop/issues/new?title=${title}&body=${body}`;
                  window.open(issueUrl, '_blank');

                  setIsSubmitOpen(false);
                  setSelectedItemToSubmit(null);
  };

  const handleTrackListTogglePlay = async (e: React.MouseEvent, track: TrackState) => {
                    e.stopPropagation();
                  await audioManager.initialize();

                  const isTrackPlaying = state.isPlaying && state.playbackMode === 'track' && state.currentTrackId === track.id;
                  if (isTrackPlaying) {
                    dispatch({ type: 'TOGGLE_PLAY' });
    } else {
                    dispatch({ type: 'LOAD_AND_PLAY_TRACK', payload: track });
    }
  };

  const handleMixListTogglePlay = async (e: React.MouseEvent, mix: MixState) => {
                    e.stopPropagation();
                  await audioManager.initialize();

                  const isMixPlaying = state.isPlaying && state.playbackMode === 'mix' && state.currentMixId === mix.id;
                  if (isMixPlaying) {
                    dispatch({ type: 'TOGGLE_PLAY' });
    } else {
                    dispatch({ type: 'LOAD_AND_PLAY_MIX', payload: mix.id });
    }
  };

                  const submittableItems = listMode === 'tracks' ? state.savedTracks : state.savedMixes;
                  const normalizedQuery = searchQuery.trim().toLowerCase();
                  const filteredCommunityTracks = normalizedQuery
                    ? state.communityTracks.filter(t =>
                      (t.name || '').toLowerCase().includes(normalizedQuery) ||
                      (t.author || '').toLowerCase().includes(normalizedQuery)
                    )
                    : state.communityTracks;
                  const filteredCommunityMixes = normalizedQuery
                    ? state.communityMixes.filter(m =>
                      (m.name || '').toLowerCase().includes(normalizedQuery) ||
                      (m.author || '').toLowerCase().includes(normalizedQuery)
                    )
                    : state.communityMixes;

                  return (
                  <div className="app-container load-screen">
                    <SectionTabs activeTab="community" />
                    <img src={`${import.meta.env.BASE_URL}doom-logo.png`} alt="Doom Loop Logo" className="doom-logo-img" />

                    <div className="segmented-control">
                      <button
                        className={`segment-btn ${listMode === 'tracks' ? 'active' : ''}`}
                        onClick={() => navigate('/community/tracks')}
                      >
                        Tracks
                      </button>
                      <button
                        className={`segment-btn ${listMode === 'mixes' ? 'active' : ''}`}
                        onClick={() => navigate('/community/mixes')}
                      >
                        Mixes
                      </button>
                    </div>

                    <div className="quick-create-panel">
                      <div className="list-search-wrapper">
                        <input
                          type="text"
                          className="list-search-input"
                          value={searchQuery}
                          onChange={e => setSearchQuery(e.target.value)}
                          placeholder={listMode === 'tracks'
                            ? `Search ${state.communityTracks.length} ${state.communityTracks.length === 1 ? 'track' : 'tracks'}`
                            : `Search ${state.communityMixes.length} ${state.communityMixes.length === 1 ? 'mix' : 'mixes'}`
                          }
                          aria-label={listMode === 'tracks' ? 'Search community tracks' : 'Search community mixes'}
                        />
                        {searchQuery && (
                          <button
                            type="button"
                            className="list-search-clear"
                            onClick={() => setSearchQuery('')}
                            aria-label="Clear search"
                          >
                            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
                              <line x1="2.5" y1="2.5" x2="9.5" y2="9.5" />
                              <line x1="9.5" y1="2.5" x2="2.5" y2="9.5" />
                            </svg>
                          </button>
                        )}
                      </div>
                      <button
                        className="quick-create-btn"
                        onClick={() => {
                          setSelectedItemToSubmit(null);
                          setIsSubmitOpen(true);
                        }}
                      >
                        {listMode === 'tracks' ? 'Submit track' : 'Submit mix'}
                      </button>
                    </div>

                    <main className="main-content">
                      {listMode === 'tracks' ? (
                        <div className="track-list">
                          {state.communityTracks.length === 0 ? (
                            <p className="empty-state">No community tracks yet.</p>
                          ) : filteredCommunityTracks.length === 0 ? (
                            <p className="empty-state">No tracks matching &ldquo;{searchQuery.trim()}&rdquo;.</p>
                          ) : (
                            filteredCommunityTracks.map(track => {
                              const isTrackPlaying = state.isPlaying && state.playbackMode === 'track' && state.currentTrackId === track.id;
                              const isInLibrary = state.savedTracks.some(t => t.id === track.id);
                              const byline = formatTrackByline(track);

                              return (
                                <div key={track.id} className="track-list-item" onClick={() => navigate(`/community/tracks/${track.id}`)}>
                                  <div className="track-list-item-main">
                                    <button
                                      className={`track-play-btn ${isTrackPlaying ? 'active' : ''}`}
                                      onClick={(e) => handleTrackListTogglePlay(e, track)}
                                      aria-label={isTrackPlaying ? "Pause Track" : "Play Track"}
                                    >
                                      <div className="track-play-icon-circle">
                                        {isTrackPlaying ? <PauseIcon /> : <PlayIcon />}
                                      </div>
                                    </button>
                                    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                                      <span className="track-item-name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{track.name}</span>
                                      {byline && (
                                        <span style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', opacity: 0.8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                          {byline}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                  <div className="track-list-item-actions">
                                    {isInLibrary ? (
                                      <button className="add-library-btn" onClick={(e) => { e.stopPropagation(); navigate(`/tracks/${track.id}`); }}>
                                        Edit in library
                                      </button>
                                    ) : (
                                      <button className="add-library-btn" onClick={(e) => { e.stopPropagation(); dispatch({ type: 'ADD_COMMUNITY_TRACK', payload: track.id }); }}>
                                        Add to library
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })
                          )}
                        </div>
                      ) : (
                        <div className="track-list">
                          {state.communityMixes.length === 0 ? (
                            <p className="empty-state">No community mixes yet.</p>
                          ) : filteredCommunityMixes.length === 0 ? (
                            <p className="empty-state">No mixes matching &ldquo;{searchQuery.trim()}&rdquo;.</p>
                          ) : (
                            filteredCommunityMixes.map(mix => {
                              const isMixPlaying = state.isPlaying && state.playbackMode === 'mix' && state.currentMixId === mix.id;
                              const hasMissingCommunityTracks = mix.items.some(
                                item => state.communityTracks.some(ct => ct.id === item.trackId) && !state.savedTracks.some(t => t.id === item.trackId)
                              );
                              const isInLibrary = state.savedMixes.some(m => m.id === mix.id) && !hasMissingCommunityTracks;

                              return (
                                <div key={mix.id} className="track-list-item" onClick={() => navigate(`/community/mixes/${mix.id}`)}>
                                  <div className="track-list-item-main">
                                    <button
                                      className={`track-play-btn ${isMixPlaying ? 'active' : ''}`}
                                      onClick={(e) => handleMixListTogglePlay(e, mix)}
                                      aria-label={isMixPlaying ? "Pause Mix" : "Play Mix"}
                                    >
                                      <div className="track-play-icon-circle">
                                        {isMixPlaying ? <PauseIcon /> : <PlayIcon />}
                                      </div>
                                    </button>
                                    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                                      <span className="track-item-name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{mix.name}</span>
                                      {mix.items.length > 0 && (
                                        <span style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', opacity: 0.8, fontVariantNumeric: 'tabular-nums', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                          {mix.items.length} track{mix.items.length !== 1 ? 's' : ''} &middot; {formatLengthFullWords(mix.lengthMinutes + (mix.items.length > 1 ? (mix.items.length - 1) * mix.crossFadeMinutes : 0))}
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                  <div className="track-list-item-actions">
                                    {isInLibrary ? (
                                      <button className="add-library-btn" onClick={(e) => { e.stopPropagation(); navigate(`/mixes/${mix.id}`); }}>
                                        Edit in library
                                      </button>
                                    ) : (
                                      <button className="add-library-btn" onClick={(e) => { e.stopPropagation(); dispatch({ type: 'ADD_COMMUNITY_MIX', payload: mix.id }); }}>
                                        Add to library
                                      </button>
                                    )}
                                  </div>
                                  <PlaybackProgressBar visible={isMixPlaying} />
                                </div>
                              );
                            })
                          )}
                        </div>
                      )}
                      <div className="create-track-container" style={{ marginTop: '20px' }}>
                        <button type="button" className="detail-action-btn" onClick={() => navigate(state.listMode === 'mixes' ? '/mixes' : '/tracks')}>Back to my library</button>
                      </div>
                    </main>

                    {isSubmitOpen && (
                      <div className="modal-overlay">
                        <div className="modal-track-list">
                          <div className="modal-header">
                            <div style={{ width: '40px' }} />
                            <h2 className="modal-title">
                              {listMode === 'tracks' ? 'Select track to submit via GitHub' : 'Select mix to submit via GitHub'}
                            </h2>
                            <button className="modal-close-btn" onClick={() => setIsSubmitOpen(false)} aria-label="Close modal">
                              <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round">
                                <line x1="18" y1="6" x2="6" y2="18"></line>
                                <line x1="6" y1="6" x2="18" y2="18"></line>
                              </svg>
                            </button>
                          </div>

                          {submittableItems.length === 0 ? (
                            <p className="empty-state" style={{ padding: '20px', color: '#888' }}>
                              {listMode === 'tracks' ? 'No saved tracks to submit.' : 'No saved mixes to submit.'}
                            </p>
                          ) : (
                            submittableItems.map(item => {
                              const isSelected = selectedItemToSubmit === item.id;
                              return (
                                <div
                                  key={item.id}
                                  className={`modal-track-item ${isSelected ? 'selected' : ''}`}
                                  onClick={() => setSelectedItemToSubmit(isSelected ? null : item.id)}
                                >
                                  <div className="custom-checkbox" />
                                  <span style={{ fontSize: '1.1rem' }}>{item.name}</span>
                                </div>
                              );
                            })
                          )}

                          <div className="modal-actions">
                            <button
                              className="create-track-btn"
                              onClick={listMode === 'tracks' ? handleSubmitTrack : handleSubmitMix}
                              disabled={!selectedItemToSubmit}
                              style={{ opacity: !selectedItemToSubmit ? 0.5 : 1 }}
                            >
                              Create submission request
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                  );
}

function CommunityTrackDetailScreen() {
  const { togglePlay } = useAudioActions();
  const { state, dispatch } = useAppState();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [isTrackInfoExpanded, setIsTrackInfoExpanded] = useState(true);
  const [isSoundsExpanded, setIsSoundsExpanded] = useState(false);

  const track = state.communityTracks.find(t => t.id === id);

  const isTrackPlaying = !!track && state.isPlaying && state.playbackMode === 'track' && state.currentTrackId === track.id;

  const handleTopPlay = async () => {
    if (!track) return;
    if (state.playbackMode === 'track' && state.currentTrackId === track.id) {
      togglePlay();
    } else {
      await audioManager.initialize();
      mixPlayer.stop();
      dispatch({ type: 'LOAD_AND_PLAY_TRACK', payload: track });
    }
  };

  useEffect(() => {
    if (track && (state.playbackMode !== 'track' || state.currentTrackId !== track.id)) {
      dispatch({ type: 'LOAD_TRACK', payload: track });
    }
  }, [track, dispatch, state.currentTrackId, state.playbackMode]);

  if (!track) return <NotFoundScreen type="Track" />;

  const isInLibrary = state.savedTracks.some(t => t.id === track.id);
  const byline = formatTrackByline(track);
  const aiLabel = track.ai === 'all' ? 'All' : track.ai === 'some' ? 'Some' : 'None';
  const trackItems = getTrackItems(track.sounds, track.soundGroups);
  const containingMixes = state.communityMixes.filter(m => m.items.some(item => item.trackId === track.id));

  return (
    <div className="app-container">
      <SectionTabs activeTab="community" />
      <div className="top-play-area">
        <button
          className="tracks-nav-btn"
          onClick={() => navigate('/community/tracks')}
          aria-label="Back to Community Tracks"
        >
          <img src={`${import.meta.env.BASE_URL}grid-icon.png`} alt="Back to tracks" className="grid-icon-img" />
        </button>
        <button
          className="play-button"
          onClick={handleTopPlay}
          aria-label={isTrackPlaying ? "Pause" : "Play"}
        >
          {isTrackPlaying ? <PauseIcon /> : <PlayIcon />}
        </button>
        <RecordButton
          name={track.name}
          isPlaying={isTrackPlaying}
          onEnsurePlaying={handleTopPlay}
        />
      </div>

      <header className="track-header" style={{ marginBottom: '24px', flexDirection: 'column', gap: '8px', position: 'relative' }}>
        <div style={{ fontSize: '2rem', fontWeight: 500, textAlign: 'center', color: 'var(--text-primary)', marginBottom: '8px', letterSpacing: '-0.5px' }}>
          {track.name}
        </div>
        <div style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', opacity: 0.8, letterSpacing: '0.5px', textAlign: 'center' }}>
          {byline ? `${byline} · ` : ''}{track.sounds.length} sound{track.sounds.length !== 1 ? 's' : ''}
        </div>
        {isInLibrary ? (
          <button className="quick-create-btn" style={{ marginTop: '12px' }} onClick={(e) => { e.stopPropagation(); navigate(`/tracks/${track.id}`); }}>
            Edit in library
          </button>
        ) : (
          <button className="quick-create-btn" style={{ marginTop: '12px' }} onClick={(e) => { e.stopPropagation(); dispatch({ type: 'ADD_COMMUNITY_TRACK', payload: track.id }); }}>
            Add track to library
          </button>
        )}
      </header>

      <main className="main-content">
        <section className={`panel-group ${!isTrackInfoExpanded ? 'collapsed' : ''}`} style={{ marginBottom: '24px' }}>
          <h2
            className="panel-title"
            onClick={() => setIsTrackInfoExpanded(!isTrackInfoExpanded)}
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0 }}
          >
            TRACK INFO
            <div className="icon-btn" style={{ width: '20px', height: '20px', marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <ChevronRightIcon isExpanded={isTrackInfoExpanded} />
            </div>
          </h2>
          {isTrackInfoExpanded && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '16px' }}>
              <div className="control-row" style={{ marginTop: '0', minHeight: '36px' }}>
                <ControlLabel help="TRACK.Author">Author</ControlLabel>
                <div
                  style={{
                    flex: 1,
                    fontSize: '0.95rem',
                    lineHeight: '1.5',
                    color: track.author ? 'var(--text-primary)' : 'var(--text-secondary)',
                    opacity: track.author ? 1 : 0.6,
                  }}
                >
                  {track.author || '—'}
                </div>
              </div>
              <div className="control-row" style={{ marginTop: '0', minHeight: '36px' }}>
                <ControlLabel help="TRACK.AI">AI</ControlLabel>
                <div
                  style={{
                    flex: 1,
                    fontSize: '0.95rem',
                    lineHeight: '1.5',
                    color: 'var(--text-primary)',
                  }}
                >
                  {aiLabel}
                </div>
              </div>
              <div className="control-row" style={{ alignItems: 'flex-start', minHeight: '36px', paddingTop: '4px' }}>
                <ControlLabel help="TRACK.Notes" style={{ paddingTop: '2px' }}>Notes</ControlLabel>
                <div
                  style={{
                    flex: 1,
                    fontSize: '0.95rem',
                    lineHeight: '1.5',
                    whiteSpace: 'pre-wrap',
                    color: track.notes ? 'var(--text-primary)' : 'var(--text-secondary)',
                    opacity: track.notes ? 1 : 0.6,
                  }}
                >
                  {track.notes || '—'}
                </div>
              </div>
            </div>
          )}
        </section>

        <section className={`panel-group ${!isSoundsExpanded ? 'collapsed' : ''}`} style={{ marginBottom: '24px' }}>
          <h2
            className="panel-title"
            onClick={() => setIsSoundsExpanded(!isSoundsExpanded)}
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0 }}
          >
            SOUNDS ({track.sounds.length})
            <div className="icon-btn" style={{ width: '20px', height: '20px', marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <ChevronRightIcon isExpanded={isSoundsExpanded} />
            </div>
          </h2>
          {isSoundsExpanded && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '16px' }}>
              {trackItems.map((item) => {
                if (item.type === 'sound') {
                  return (
                    <div
                      key={item.sound.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '8px 12px',
                        borderRadius: '8px',
                        backgroundColor: 'rgba(255, 255, 255, 0.03)',
                        opacity: item.sound.isMuted ? 0.45 : 1,
                      }}
                    >
                      <span style={{ fontSize: '0.95rem', color: 'var(--text-primary)' }}>{item.sound.name}</span>
                      <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                        {item.sound.sourceType === 'tone' ? (item.sound.oscillatorType || 'tone') : item.sound.sourceType}
                      </span>
                    </div>
                  );
                }
                return (
                  <div
                    key={item.group.id}
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '6px',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid var(--border-color)',
                      opacity: item.group.isMuted ? 0.45 : 1,
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-secondary)', letterSpacing: '0.5px' }}>
                        {item.group.name || 'Sound Group'}
                      </span>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', opacity: 0.75, textTransform: 'uppercase' }}>
                        {item.group.playMode || 'random'}
                      </span>
                    </div>
                    {item.sounds.map(s => (
                      <div
                        key={s.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          padding: '6px 10px',
                          borderRadius: '6px',
                          backgroundColor: 'rgba(255, 255, 255, 0.03)',
                          opacity: s.isMuted ? 0.45 : 1,
                        }}
                      >
                        <span style={{ fontSize: '0.92rem', color: 'var(--text-primary)' }}>{s.name}</span>
                        <span style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                          {s.sourceType === 'tone' ? (s.oscillatorType || 'tone') : s.sourceType}
                        </span>
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {containingMixes.length > 0 && (
          <div style={{ marginTop: '8px' }}>
            <h2 className="panel-title" style={{ marginBottom: '12px', cursor: 'default' }}>
              APPEARS IN
            </h2>
            <div className="track-list" style={{ marginTop: '0' }}>
              {containingMixes.map(mix => (
                <div
                  key={mix.id}
                  className="track-list-item"
                  onClick={() => navigate(`/community/mixes/${mix.id}`)}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                    <span className="track-item-name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{mix.name}</span>
                    {mix.items.length > 0 && (
                      <span style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', opacity: 0.8, fontVariantNumeric: 'tabular-nums' }}>
                        {mix.items.length} track{mix.items.length !== 1 ? 's' : ''} &middot; {formatLengthFullWords(mix.lengthMinutes + (mix.items.length > 1 ? (mix.items.length - 1) * mix.crossFadeMinutes : 0))}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

                  function CommunityMixDetailScreen() {
  const {togglePlay} = useAudioActions();
                  const {state, dispatch} = useAppState();
                  const {id} = useParams<{ id: string }>();
                  const navigate = useNavigate();

                  const [, setTick] = useState(0);
                  const [expandedMixInfoId, setExpandedMixInfoId] = useState<string | null>(null);
                  const isMixInfoExpanded = expandedMixInfoId === id;

  useEffect(() => {
    const interval = setInterval(() => setTick(t => t + 1), 500);
    return () => clearInterval(interval);
  }, []);

  const mix = state.communityMixes.find(m => m.id === id);

  const isMixPlaying = !!mix && state.isPlaying && state.playbackMode === 'mix' && state.currentMixId === mix.id;
  const handleTopPlay = async () => {
    if (!mix) return;
    if (state.playbackMode === 'mix' && state.currentMixId === mix.id) {
      // Pause, or resume from where it was paused
      togglePlay();
    } else {
      // Something else (e.g. a track) is loaded/playing: stop it and start this mix from the beginning
      await audioManager.initialize();
      mixPlayer.stop();
      mixPlayer.pendingSeekItemId = null;
      dispatch({ type: 'LOAD_AND_PLAY_MIX', payload: mix.id });
    }
  };

  useEffect(() => {
    if (mix && state.currentMixId !== mix.id) {
                    dispatch({ type: 'LOAD_MIX', payload: mix.id });
    }
  }, [mix, dispatch, state.currentMixId]);

                  if (!mix) return <NotFoundScreen type="Mix" />;

                  return (
                  <div className="app-container">
                    <SectionTabs activeTab="community" />
                    <div className="top-play-area">
                      <button
                        className="tracks-nav-btn"
                        onClick={() => navigate('/community/mixes')}
                        aria-label="Back to Community"
                      >
                        <img src={`${import.meta.env.BASE_URL}grid-icon.png`} alt="Back to mixes" className="grid-icon-img" />
                      </button>
                      <button
                        className="play-button"
                        onClick={handleTopPlay}
                        aria-label={isMixPlaying ? "Pause" : "Play"}
                      >
                        {isMixPlaying ? <PauseIcon /> : <PlayIcon />}
                      </button>
                      <RecordButton
                        name={mix.name}
                        isMix
                        isPlaying={isMixPlaying}
                        onEnsurePlaying={handleTopPlay}
                      />
                    </div>

                    <header className="track-header" style={{ marginBottom: '24px', flexDirection: 'column', gap: '8px', position: 'relative' }}>
                      <div style={{ fontSize: '2rem', fontWeight: 500, textAlign: 'center', color: 'var(--text-primary)', marginBottom: '8px', letterSpacing: '-0.5px' }}>
                        {mix.name}
                      </div>
                      <div style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', opacity: 0.8, letterSpacing: '0.5px' }}>
                        {mix.items.length} track{mix.items.length !== 1 ? 's' : ''}
                        {mix.items.length > 0 && ` · ${formatLengthFullWords(mix.lengthMinutes + (mix.items.length > 1 ? (mix.items.length - 1) * mix.crossFadeMinutes : 0))}`}
                      </div>
                      {state.savedMixes.some(m => m.id === mix.id) && !mix.items.some(item => state.communityTracks.some(ct => ct.id === item.trackId) && !state.savedTracks.some(t => t.id === item.trackId)) ? (
                        <button className="quick-create-btn" style={{ marginTop: '12px' }} onClick={(e) => { e.stopPropagation(); navigate(`/mixes/${mix.id}`); }}>
                          Edit in library
                        </button>
                      ) : (
                        <button className="quick-create-btn" style={{ marginTop: '12px' }} onClick={(e) => { e.stopPropagation(); dispatch({ type: 'ADD_COMMUNITY_MIX', payload: mix.id }); }}>
                          Add mix to library
                        </button>
                      )}
                    </header>

                    <main className="main-content">
                      <section className={`panel-group ${!isMixInfoExpanded ? 'collapsed' : ''}`} style={{ marginBottom: '24px' }}>
                        <h2
                          className="panel-title"
                          onClick={() => setExpandedMixInfoId(isMixInfoExpanded ? null : (id ?? null))}
                          style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: 0 }}
                        >
                          MIX INFO
                          <div className="icon-btn" style={{ width: '20px', height: '20px', marginLeft: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <ChevronRightIcon isExpanded={isMixInfoExpanded} />
                          </div>
                        </h2>
                        {isMixInfoExpanded && (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '16px' }}>
                            <div className="control-row" style={{ marginTop: '0', minHeight: '36px' }}>
                              <ControlLabel help="MIX.Author">Author</ControlLabel>
                              <div
                                style={{
                                  flex: 1,
                                  fontSize: '0.95rem',
                                  lineHeight: '1.5',
                                  color: mix.author ? 'var(--text-primary)' : 'var(--text-secondary)',
                                  opacity: mix.author ? 1 : 0.6,
                                }}
                              >
                                {mix.author || '—'}
                              </div>
                            </div>
                            <div className="control-row" style={{ alignItems: 'flex-start', minHeight: '36px', paddingTop: '4px' }}>
                              <ControlLabel help="MIX.Notes" style={{ paddingTop: '2px' }}>Notes</ControlLabel>
                              <div
                                style={{
                                  flex: 1,
                                  fontSize: '0.95rem',
                                  lineHeight: '1.5',
                                  whiteSpace: 'pre-wrap',
                                  color: mix.notes ? 'var(--text-primary)' : 'var(--text-secondary)',
                                  opacity: mix.notes ? 1 : 0.6,
                                }}
                              >
                                {mix.notes || '—'}
                              </div>
                            </div>
                          </div>
                        )}
                      </section>

                      <div className="track-list" style={{ marginTop: '0' }}>
                        {mix.items.map((item) => {
                          const track = state.communityTracks.find(t => t.id === item.trackId) || state.savedTracks.find(t => t.id === item.trackId);
                          if (!track) return null;
                          const isMixLoaded = state.playbackMode === 'mix' && state.currentMixId === mix.id;
                          const isTrackPlaying = isMixLoaded && state.isPlaying && mixPlayer.isTrackPlaying(item.id);

                          const N = mix.items.length;
                          const totalLengthSec = mix.lengthMinutes * 60;
                          const crossfadeSec = Math.min(mix.crossFadeMinutes, getMaxCrossFadeMinutes(mix)) * 60;
                          const totalTargetDuration = totalLengthSec + (N > 1 ? (N - 1) * crossfadeSec : 0);
                          const totalWeight = mix.items.reduce((sum, it) => sum + (it.weight || 1), 0);
                          const itemWeight = item.weight || 1;
                          const itemLengthSec = (itemWeight / totalWeight) * totalTargetDuration;
                          let itemTimeString = '';
                          if (itemLengthSec >= 3600) {
                            itemTimeString = formatLength(itemLengthSec / 60);
                          } else {
                            const m = Math.floor(itemLengthSec / 60);
                            const s = Math.floor(itemLengthSec % 60).toString().padStart(2, '0');
                            itemTimeString = `${m}:${s}`;
                          }
                          const byline = formatTrackByline(track);
                          return (
                            <div
                              key={item.id}
                              className="track-list-item"
                            >
                              <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flex: 1, minWidth: 0 }}>
                                <button
                                  className={`track-play-btn ${isTrackPlaying ? 'active' : ''}`}
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    if (isTrackPlaying || (isMixLoaded && mixPlayer.isTrackPaused(item.id))) {
                                      // Playing -> pause; paused -> resume from where it was paused
                                      togglePlay();
                                    } else {
                                      await audioManager.initialize();
                                      mixPlayer.pendingSeekItemId = item.id;
                                      if (!isMixLoaded) mixPlayer.stop(); // outside track playing: start fresh
                                      if (!state.isPlaying || !isMixLoaded) {
                                        dispatch({ type: 'LOAD_AND_PLAY_MIX', payload: mix.id });
                                      } else {
                                        mixPlayer.seekToItem(item.id);
                                        mixPlayer.pendingSeekItemId = null;
                                      }
                                    }
                                    setTick(t => t + 1);
                                  }}
                                  aria-label={isTrackPlaying ? "Pause Track" : "Play Track"}
                                >
                                  <div className="track-play-icon-circle">
                                    {isTrackPlaying ? <PauseIcon /> : <PlayIcon />}
                                  </div>
                                </button>
                                <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                                  <span className="track-item-name" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{track.name}</span>
                                  <span style={{ fontSize: '0.9rem', color: 'var(--text-secondary)', opacity: 0.8, fontVariantNumeric: 'tabular-nums', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {byline ? `${byline} \u00B7 ${itemTimeString}` : itemTimeString}
                                  </span>
                                </div>
                              </div>
                              <PlaybackProgressBar visible={isTrackPlaying} mixItemId={item.id} />
                            </div>
                          );
                        })}
                      </div>
                    </main>
                  </div>
                  );
}

function ImportSharedScreen({ kind }: { kind: 'track' | 'mix' }) {
  const { state, dispatch } = useAppState();
  const navigate = useNavigate();
  const location = useLocation();
  const handledRef = useRef(false);

  useEffect(() => {
    if (handledRef.current) return;
    handledRef.current = true;

    const params = new URLSearchParams(location.search);
    const data = params.get('d');
    if (!data) {
      dispatch({ type: 'SET_TOAST', payload: 'Invalid share link.' });
      navigate(kind === 'track' ? '/tracks' : '/mixes', { replace: true });
      return;
    }

    (async () => {
      try {
        if (kind === 'track') {
          const track = await decodeEmbedPayload<TrackState>(data);
          const targetId = track.id || `track-${Date.now()}`;
          const existing = state.savedTracks.find(t => t.id === targetId);
          if (!existing) {
            dispatch({ type: 'IMPORT_TRACK', payload: { ...track, id: targetId, _preserveId: true } });
          }
          navigate(`/tracks/${encodeURIComponent(targetId)}`, { replace: true });
        } else {
          const payload = await decodeEmbedPayload<EmbeddedMixPayload>(data);
          if (!payload?.mix) {
            throw new Error('Missing mix payload');
          }
          const targetId = payload.mix.id || `mix-${Date.now()}`;
          const existing = state.savedMixes.find(m => m.id === targetId);
          if (!existing) {
            dispatch({
              type: 'IMPORT_MIX',
              payload: { mix: { ...payload.mix, id: targetId }, tracks: payload.tracks || [], preserveId: true },
            });
          }
          navigate(`/mixes/${encodeURIComponent(targetId)}`, { replace: true });
        }
      } catch (err) {
        console.error('Failed to open shared embed:', err);
        dispatch({ type: 'SET_TOAST', payload: `Could not open shared ${kind}.` });
        navigate(kind === 'track' ? '/tracks' : '/mixes', { replace: true });
      }
    })();
  }, [kind, location.search, state.savedTracks, state.savedMixes, dispatch, navigate]);

  return (
    <div className="app-container load-screen">
      <p className="empty-state" style={{ marginTop: '100px' }}>Opening in Doom Loop…</p>
    </div>
  );
}

                  function RouteSync() {
  const {state, dispatch} = useAppState();
                  const navigate = useNavigate();
                  const location = useLocation();
                  const currentPath = location.pathname;

                  const prevTrackId = useRef(state.currentTrackId);
                  const prevMixId = useRef(state.currentMixId);
                  const prevScreen = useRef(state.currentScreen);

  useEffect(() => {
    // Sync URL -> State
    const isMixDetail = currentPath.startsWith('/mixes/') || currentPath.startsWith('/community/mixes/') && currentPath.length > 17;
                  const isTrackDetail = currentPath.startsWith('/tracks/') || (currentPath.startsWith('/community/tracks/') && currentPath.length > 18);

                  if (isTrackDetail && state.currentScreen !== 'main') {
                    dispatch({ type: 'SET_SCREEN', payload: 'main' });
    } else if (isMixDetail && state.currentScreen !== 'mixDetail') {
                    dispatch({ type: 'SET_SCREEN', payload: 'mixDetail' });
    } else if (!isTrackDetail && !isMixDetail && state.currentScreen !== 'load') {
                    dispatch({ type: 'SET_SCREEN', payload: 'load' });
    }

                  // Sync State -> URL
                  if (state.currentScreen === 'main' && prevScreen.current === 'load' && state.currentTrackId !== prevTrackId.current) {
      if (!currentPath.startsWith('/tracks/') && !currentPath.startsWith('/community/tracks/')) navigate(`/tracks/${state.currentTrackId}`);
    } else if (state.currentScreen === 'mixDetail' && prevScreen.current === 'load' && state.currentMixId !== prevMixId.current) {
      // Only force navigate to /mixes/ if we aren't already on the community mix screen.
      if (!currentPath.startsWith('/mixes/') && !currentPath.startsWith('/community/mixes/')) {
                    navigate(`/mixes/${state.currentMixId}`);
      }
    }

                  prevTrackId.current = state.currentTrackId;
                  prevMixId.current = state.currentMixId;
                  prevScreen.current = state.currentScreen;
  }, [state.currentScreen, state.currentTrackId, state.currentMixId, currentPath, navigate, dispatch]);

                  return null;
}

                  function App() {
  const {state, dispatch} = useAppState();
                  const location = useLocation();

  useEffect(() => {
    // Intercept real URL paths (like /community) that the static server/Vite might serve
    // before the HashRouter processes the empty hash, and rewrite them to the correct hash.
    if (window.location.pathname === '/community' || window.location.pathname === '/community/') {
                    window.location.replace('/#/community/mixes');
                  return;
    }
                  window.scrollTo(0, 0);
  }, [location.pathname]);

  useEffect(() => {
    const optOutChange = consumePendingOptOutToast() ?? handleAnalyticsOptOutFromUrl(location.search);
    if (optOutChange === 'disabled') {
      dispatch({ type: 'SET_TOAST', payload: 'Analytics disabled on this device.' });
    } else if (optOutChange === 'enabled') {
      dispatch({ type: 'SET_TOAST', payload: 'Analytics re-enabled on this device.' });
    }
    initAnalytics();
  }, [location.search, dispatch]);

  const latestPathnameRef = useRef(location.pathname);
  latestPathnameRef.current = location.pathname;

  useEffect(() => {
    trackPageView(location.pathname, state.communityTracks, state.communityMixes);
  }, [location.pathname, state.communityTracks, state.communityMixes]);

  useEffect(() => {
    if (!state.isPlaying) return;

    const playSource = getPlaybackSourceForPath(latestPathnameRef.current);

    const timer = setTimeout(() => {
      if (state.playbackMode === 'mix' && state.currentMixId) {
        const commMix = state.communityMixes.find(m => m.id === state.currentMixId);
        const savedMix = state.savedMixes.find(m => m.id === state.currentMixId);
        const mix = commMix || savedMix;
        if (mix) {
          trackPlayback({
            kind: 'mix',
            id: mix.id,
            name: mix.name,
            isCommunity: !!commMix,
            source: playSource,
          });
        }
      } else if (state.playbackMode === 'track' && state.currentTrackId) {
        const commTrack = state.communityTracks.find(t => t.id === state.currentTrackId);
        const savedTrack = state.savedTracks.find(t => t.id === state.currentTrackId);
        const track = commTrack || savedTrack;
        if (track) {
          trackPlayback({
            kind: 'track',
            id: track.id,
            name: track.name,
            isCommunity: !!commTrack,
            source: playSource,
          });
        }
      }
    }, 10000);

    return () => clearTimeout(timer);
  }, [
    state.isPlaying,
    state.playbackMode,
    state.currentTrackId,
    state.currentMixId,
    state.communityTracks,
    state.communityMixes,
    state.savedTracks,
    state.savedMixes,
  ]);

  // Track individual tracks that play for 10+ seconds inside an active mix
  useEffect(() => {
    if (!state.isPlaying || state.playbackMode !== 'mix' || !state.currentMixId) return;

    const secondsByItemId = new Map<string, number>();
    const reportedItemIds = new Set<string>();

    const interval = setInterval(() => {
      const mixTrackSource = latestPathnameRef.current.startsWith('/community/')
        ? 'community-mix-track'
        : 'library-mix-track';

      for (const item of mixPlayer.selectedMixItems) {
        if (!mixPlayer.isTrackPlaying(item.id) || reportedItemIds.has(item.id)) continue;
        const nextSec = (secondsByItemId.get(item.id) ?? 0) + 2;
        secondsByItemId.set(item.id, nextSec);
        if (nextSec >= 10) {
          reportedItemIds.add(item.id);
          const commTrack = state.communityTracks.find(t => t.id === item.trackId);
          const savedTrack = state.savedTracks.find(t => t.id === item.trackId);
          const track = commTrack || savedTrack;
          if (track) {
            trackPlayback({
              kind: 'track',
              id: track.id,
              name: track.name,
              isCommunity: !!commTrack,
              source: mixTrackSource,
            });
          }
        }
      }
    }, 2000);

    return () => clearInterval(interval);
  }, [
    state.isPlaying,
    state.playbackMode,
    state.currentMixId,
    state.communityTracks,
    state.savedTracks,
  ]);

  useEffect(() => {
    if (state.toastMessage) {
      const timer = setTimeout(() => {
                    dispatch({ type: 'SET_TOAST', payload: null });
      }, 3000);
      return () => clearTimeout(timer);
    }
  }, [state.toastMessage, dispatch]);

                  const navigate = useNavigate();
                  const isEmbedPath = location.pathname.startsWith('/embed/');

                  return (
                  <>
                    {!isEmbedPath && <RouteSync />}
                    <Routes>
                      <Route path="/" element={<Navigate to={{ pathname: '/tracks', search: location.search }} replace />} />
                      <Route path="/tracks" element={<ListScreen listMode="tracks" />} />
                      <Route path="/tracks/:id" element={<TrackDetailScreen />} />
                      <Route path="/mixes" element={<ListScreen listMode="mixes" />} />
                      <Route path="/mixes/:id" element={<MixDetailScreen />} />

                      <Route path="/community" element={<Navigate to="/community/mixes" replace />} />
                      <Route path="/community/tracks" element={<CommunityListScreen listMode="tracks" />} />
                      <Route path="/community/tracks/:id" element={<CommunityTrackDetailScreen />} />
                      <Route path="/community/mixes" element={<CommunityListScreen listMode="mixes" />} />
                      <Route path="/community/mixes/:id" element={<CommunityMixDetailScreen />} />

                      <Route path="/import/track" element={<ImportSharedScreen kind="track" />} />
                      <Route path="/import/mix" element={<ImportSharedScreen kind="mix" />} />
                      <Route path="/embed/*" element={<EmbedPlayer />} />

                      <Route path="/about" element={<AboutScreen />} />
                      <Route path="/privacy" element={<PrivacyScreen />} />
                      <Route path="*" element={<NotFoundScreen />} />
                    </Routes>

                    {!isEmbedPath && (
                      <footer className="app-footer">
                        &copy; 2026 <a href="https://www.timpaul.co.uk" target="_blank" rel="noopener noreferrer">Tim Paul</a> &middot; <button className="text-btn" onClick={() => navigate('/about')}>What <em>is</em> this?</button> &middot; <button className="text-btn" onClick={() => navigate('/privacy')}>Privacy</button>
                      </footer>
                    )}

                    {state.toastMessage && (
                      <div className="toast-notification">
                        {state.toastMessage}
                      </div>
                    )}
                  </>
                  );
}

                  export default App;
