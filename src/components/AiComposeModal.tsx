import { useEffect, useMemo, useRef, useState } from 'react';
import type { MixState, TrackState } from '../types';
import { buildAiPrompt, parseAndFixPatchInput } from '../utils/aiPatch';

interface AiComposeModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: 'prompt' | 'paste';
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
  initialTab = 'prompt',
  defaultKind = 'track',
  currentTrack,
  currentMix,
  savedTracks = [],
  communityTracks = [],
  onImportTrack,
  onImportMix,
  onToast,
}: AiComposeModalProps) {
  const [activeTab, setActiveTab] = useState<'prompt' | 'paste'>(initialTab);
  const [composeKind, setComposeKind] = useState<'track' | 'mix'>(
    currentMix ? 'mix' : currentTrack ? 'track' : defaultKind
  );
  const [userIdea, setUserIdea] = useState('');
  const [copied, setCopied] = useState(false);
  const [pastedText, setPastedText] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isEditingExisting = Boolean(currentTrack || currentMix);

  const resetKey = `${isOpen}:${initialTab}:${defaultKind}:${currentTrack?.id ?? ''}:${currentMix?.id ?? ''}`;
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    if (isOpen) {
      setActiveTab(initialTab);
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
      onImportTrack(result.track, mode);
    } else {
      onImportMix(result.mix, result.tracks);
    }
    onClose();
  };

  const modalTitle = currentTrack
    ? 'Compose track with AI'
    : currentMix
      ? 'Compose mix with AI'
      : 'Compose with AI';

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-track-list embed-modal-content ai-compose-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ width: '40px' }} />
          <h2 className="modal-title">{modalTitle}</h2>
          <button type="button" className="modal-close-btn" onClick={onClose} aria-label="Close modal">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="segmented-control" style={{ marginTop: 0 }}>
          <button
            type="button"
            className={`segment-btn ${activeTab === 'prompt' ? 'active' : ''}`}
            onClick={() => setActiveTab('prompt')}
          >
            1. Copy prompt
          </button>
          <button
            type="button"
            className={`segment-btn ${activeTab === 'paste' ? 'active' : ''}`}
            onClick={() => setActiveTab('paste')}
          >
            2. Paste JSON
          </button>
        </div>

        {activeTab === 'prompt' ? (
          <>
            {!isEditingExisting && (
              <div className="embed-modal-section">
                <div className="embed-modal-label">Create a</div>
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
              </div>
            )}

            <div className="embed-modal-section">
              <div className="embed-modal-label">
                {isEditingExisting ? 'What should the AI change? (optional)' : 'Describe the mood or style (optional)'}
              </div>
              <textarea
                className="embed-code-textarea ai-idea-textarea"
                value={userIdea}
                onChange={(e) => setUserIdea(e.target.value)}
                placeholder={
                  currentTrack
                    ? 'e.g. Make the pad darker and slower, add a sparse high metallic bell, widen stereo'
                    : currentMix
                      ? 'e.g. Add a brighter closing movement in G major and lengthen the crossfades'
                      : composeKind === 'mix'
                        ? 'e.g. A 4-movement nocturnal ambient drone suite (~15 min) drifting from C minor to Eb major'
                        : 'e.g. A warm, slowly evolving C minor tape-loop drone with a sub floor and sparse harp notes'
                }
                rows={2}
              />
            </div>

            <div className="embed-modal-section">
              <div className="embed-modal-label">
                {isEditingExisting ? 'Prompt + current patch JSON' : 'Prompt + Doom Loop schema'}
              </div>
              <textarea
                className="embed-code-textarea ai-prompt-preview"
                readOnly
                value={generatedPrompt}
                onClick={(e) => e.currentTarget.select()}
                aria-label="AI prompt"
                rows={6}
              />
              <p className="embed-modal-hint">
                Works with Claude, ChatGPT, Gemini, or any local LLM. Copy this prompt, paste it into your chat, then bring the reply back to <strong>2. Paste JSON</strong>.
              </p>
            </div>

            <div className="modal-actions ai-modal-actions">
              <button
                type="button"
                className="create-track-btn"
                onClick={handleCopyPrompt}
              >
                {copied ? 'Copied!' : 'Copy prompt'}
              </button>
              <button
                type="button"
                className="detail-action-btn"
                onClick={() => setActiveTab('paste')}
              >
                Have JSON? Paste it →
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="embed-modal-section">
              <div className="ai-paste-header">
                <div className="embed-modal-label">Paste LLM response or drop .json</div>
                <button
                  type="button"
                  className="ai-file-link"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Choose .json file
                </button>
                <input
                  type="file"
                  accept=".json,application/json,text/plain"
                  style={{ display: 'none' }}
                  ref={fileInputRef}
                  onChange={(e) => {
                    handleFileLoad(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </div>
              <textarea
                className={`embed-code-textarea ai-paste-textarea ${isDragOver ? 'drag-over' : ''}`}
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
                placeholder={'Paste the LLM\'s entire reply here — markdown fences, comments, and surrounding text are cleaned up automatically.'}
                rows={8}
                autoFocus
              />
            </div>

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

            <div className="modal-actions ai-modal-actions">
              {parsedOutcome?.ok && parsedOutcome.result.kind === 'track' && currentTrack ? (
                <>
                  <button
                    type="button"
                    className="create-track-btn"
                    onClick={() => handleImport('replace')}
                  >
                    Replace current track
                  </button>
                  <button
                    type="button"
                    className="detail-action-btn"
                    onClick={() => handleImport('new')}
                  >
                    Import as new track
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="create-track-btn"
                  disabled={!parsedOutcome?.ok}
                  style={{ opacity: parsedOutcome?.ok ? 1 : 0.45 }}
                  onClick={() => handleImport('new')}
                >
                  {parsedOutcome?.ok
                    ? parsedOutcome.result.kind === 'mix'
                      ? 'Import mix'
                      : 'Import track'
                    : 'Import patch'}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
