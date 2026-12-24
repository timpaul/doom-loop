import { useEffect, useMemo, useState } from 'react';
import type { MixState, TrackState } from '../types';
import { buildAiPrompt, parseAndFixPatchInput } from '../utils/aiPatch';

interface AiComposeModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultKind?: 'track' | 'mix';
  currentTrack?: TrackState;
  currentMix?: MixState;
  savedTracks?: TrackState[];
  communityTracks?: TrackState[];
  onImportTrack: (track: TrackState, mode: 'new' | 'replace') => void;
  onImportMix: (mix: MixState, tracks: TrackState[]) => void;
  onToast?: (message: string) => void;
}

export function AiComposeModal({
  isOpen,
  onClose,
  defaultKind = 'track',
  currentTrack,
  currentMix,
  savedTracks = [],
  communityTracks = [],
  onImportTrack,
  onImportMix,
  onToast,
}: AiComposeModalProps) {
  const [composeKind, setComposeKind] = useState<'track' | 'mix'>(
    currentMix ? 'mix' : currentTrack ? 'track' : defaultKind
  );
  const [userIdea, setUserIdea] = useState('');
  const [copied, setCopied] = useState(false);
  const [pastedText, setPastedText] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);

  const isEditingExisting = Boolean(currentTrack || currentMix);

  const resetKey = `${isOpen}:${defaultKind}:${currentTrack?.id ?? ''}:${currentMix?.id ?? ''}`;
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    if (isOpen) {
      setComposeKind(currentMix ? 'mix' : currentTrack ? 'track' : defaultKind);
      setCopied(false);
      setIsDragOver(false);
    } else {
      setUserIdea('');
      setPastedText('');
      setCopied(false);
      setIsDragOver(false);
    }
  }

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const bundledTracks = useMemo(() => {
    if (!currentMix) return [];
    const seen = new Set<string>();
    const result: TrackState[] = [];
    for (const item of currentMix.items) {
      if (seen.has(item.trackId)) continue;
      seen.add(item.trackId);
      const found =
        savedTracks.find(t => t.id === item.trackId) ||
        communityTracks.find(t => t.id === item.trackId);
      if (found) result.push(found);
    }
    return result;
  }, [currentMix, savedTracks, communityTracks]);

  const generatedPrompt = useMemo(
    () =>
      buildAiPrompt({
        kind: composeKind,
        userIdea,
        currentTrack,
        currentMix,
        bundledTracks,
      }),
    [composeKind, userIdea, currentTrack, currentMix, bundledTracks]
  );

  const parsedOutcome = useMemo(() => {
    if (!pastedText.trim()) return null;
    return parseAndFixPatchInput(pastedText);
  }, [pastedText]);

  if (!isOpen) return null;

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(generatedPrompt);
      setCopied(true);
      onToast?.('Prompt copied — paste it into any LLM');
      setTimeout(() => setCopied(false), 2200);
    } catch (err) {
      console.error('Failed to copy AI prompt:', err);
      onToast?.('Could not copy to clipboard');
    }
  };

  const handleFileLoad = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const text = typeof event.target?.result === 'string' ? event.target.result : '';
      setPastedText(text);
    };
    reader.readAsText(file);
  };

  const handleImport = (mode: 'new' | 'replace' = 'new') => {
    if (!parsedOutcome || !parsedOutcome.ok) return;
    const { result } = parsedOutcome;
    if (result.kind === 'track') {
      const nextAi = currentTrack
        ? (currentTrack.ai ?? 'none') === 'none'
          ? 'some'
          : currentTrack.ai
        : 'all';
      onImportTrack({ ...result.track, ai: nextAi }, mode);
    } else {
      const updatedTracks = result.tracks.map(track => {
        if (!currentMix) {
          return { ...track, ai: 'all' as const };
        }
        const prevTrack =
          bundledTracks.find(t => t.id === track.id) ||
          savedTracks.find(t => t.id === track.id);
        if (!prevTrack) {
          return { ...track, ai: 'all' as const };
        }
        const nextAi = (prevTrack.ai ?? 'none') === 'none' ? 'some' : prevTrack.ai;
        return { ...track, ai: nextAi };
      });
      onImportMix(result.mix, updatedTracks);
    }
    onClose();
  };

  const modalTitle = currentTrack
    ? 'Edit track with AI'
    : currentMix
      ? 'Edit mix with AI'
      : 'Compose with AI';

  const primarySubmitMode: 'new' | 'replace' =
    parsedOutcome?.ok && parsedOutcome.result.kind === 'track' && currentTrack
      ? 'replace'
      : 'new';

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-track-list" onClick={(e) => e.stopPropagation()}>
        <div className="about-close-bar" style={{ marginTop: 0, marginBottom: '24px' }}>
          <button
            type="button"
            className="modal-close-btn about-close-btn"
            onClick={onClose}
            aria-label="Close modal"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <section className="welcome-panel ai-flow-panel">
          <h2 className="welcome-title">{modalTitle}</h2>
          <p className="ai-flow-subtitle">
            Works with Claude, ChatGPT, Gemini, or any local LLM.
          </p>

          {!isEditingExisting && (
            <div className="segmented-control" style={{ marginTop: 0 }}>
              <button
                type="button"
                className={`segment-btn ${composeKind === 'track' ? 'active' : ''}`}
                onClick={() => setComposeKind('track')}
              >
                Track
              </button>
              <button
                type="button"
                className={`segment-btn ${composeKind === 'mix' ? 'active' : ''}`}
                onClick={() => setComposeKind('mix')}
              >
                Mix
              </button>
            </div>
          )}

          <div className="ai-step-section">
            <div className="ai-step-label">Step 1: Write your prompt</div>
            <textarea
              className="embed-code-textarea ai-flow-textarea"
              value={userIdea}
              onChange={(e) => setUserIdea(e.target.value)}
              placeholder={
                currentTrack
                  ? 'Describe what you want - e.g. Make the pad darker and slower, add a sparse high metallic bell, widen stereo'
                  : currentMix
                    ? 'Describe what you want - e.g. Add a brighter closing movement in G major and lengthen the crossfades'
                    : composeKind === 'mix'
                      ? 'Describe what you want - e.g. A 4-movement nocturnal ambient drone suite (~15 min) drifting from C minor to Eb major'
                      : 'Describe what you want - e.g. A warm, slowly evolving C minor tape-loop drone with a sub floor and sparse harp notes'
              }
              rows={4}
            />
          </div>

          <div className="ai-step-section">
            <div className="ai-step-label">Step 2: Paste your prompt into an AI agent</div>
            <p className="ai-step-hint">
              Extra information will be added to the prompt, so the agent knows what to do.
            </p>
            <div className="ai-step-action">
              <button
                type="button"
                className="create-track-btn"
                onClick={handleCopyPrompt}
              >
                {copied ? 'Copied!' : 'Copy prompt'}
              </button>
            </div>
          </div>

          <div className="ai-step-section">
            <div className="ai-step-label">Step 3: Paste the response</div>
            <p className="ai-step-hint">
              The AI agent should respond to your prompt with valid JSON code.
            </p>
            <textarea
              className={`embed-code-textarea ai-flow-textarea ${isDragOver ? 'drag-over' : ''}`}
              value={pastedText}
              onChange={(e) => setPastedText(e.target.value)}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragOver(true);
              }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragOver(false);
                const file = e.dataTransfer.files?.[0];
                if (file) {
                  handleFileLoad(file);
                } else {
                  const text = e.dataTransfer.getData('text/plain');
                  if (text) setPastedText(text);
                }
              }}
              placeholder="Paste the JSON code here"
              rows={4}
            />

            {parsedOutcome && (
              <div className={`ai-validation-box ${parsedOutcome.ok ? 'valid' : 'error'}`}>
                {parsedOutcome.ok ? (
                  <>
                    <div className="ai-validation-title">
                      {parsedOutcome.result.kind === 'track'
                        ? `Track: ${parsedOutcome.result.track.name} · ${parsedOutcome.result.track.sounds.length} sound${parsedOutcome.result.track.sounds.length === 1 ? '' : 's'}`
                        : `Mix: ${parsedOutcome.result.mix.name} · ${parsedOutcome.result.tracks.length} track${parsedOutcome.result.tracks.length === 1 ? '' : 's'}`}
                    </div>
                    {parsedOutcome.result.fixes.length > 0 && (
                      <ul className="ai-validation-list">
                        {parsedOutcome.result.fixes.map((fix, i) => (
                          <li key={`fix-${i}`}>Auto-fixed: {fix}</li>
                        ))}
                      </ul>
                    )}
                    {parsedOutcome.result.warnings.length > 0 && (
                      <ul className="ai-validation-list warning">
                        {parsedOutcome.result.warnings.map((warn, i) => (
                          <li key={`warn-${i}`}>Heads up: {warn}</li>
                        ))}
                      </ul>
                    )}
                  </>
                ) : (
                  <div className="ai-validation-title">{parsedOutcome.error}</div>
                )}
              </div>
            )}

            <div className="ai-step-action">
              <button
                type="button"
                className="create-track-btn"
                disabled={!parsedOutcome?.ok}
                style={{ opacity: parsedOutcome?.ok ? 1 : 0.45 }}
                onClick={() => handleImport(primarySubmitMode)}
              >
                Submit
              </button>
              {parsedOutcome?.ok && parsedOutcome.result.kind === 'track' && currentTrack && (
                <button
                  type="button"
                  className="ai-secondary-link"
                  onClick={() => handleImport('new')}
                >
                  or import as a new track
                </button>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
