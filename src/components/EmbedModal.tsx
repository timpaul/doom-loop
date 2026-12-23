import { useEffect, useState } from 'react';
import type { MixState, TrackState } from '../types';
import { Slider } from './Slider';
import {
  buildIframeSnippet,
  buildMixEmbedUrl,
  buildTrackEmbedUrl,
} from '../utils/embed';

const MIN_TRACK_LENGTH_MINUTES = 1;
const MAX_TRACK_LENGTH_MINUTES = 480;
const DEFAULT_TRACK_LENGTH_MINUTES = 5;

function formatTrackLength(minutes: number): string {
  const rounded = Math.max(1, Math.round(minutes));
  if (rounded < 60) return `${rounded} m`;
  const hrs = Math.floor(rounded / 60);
  const mins = rounded % 60;
  return mins > 0 ? `${hrs}h ${mins} m` : `${hrs} h`;
}

interface EmbedModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCopied?: () => void;
  kind: 'track' | 'mix';
  track?: TrackState;
  mix?: MixState;
  savedTracks?: TrackState[];
  communityTracks: TrackState[];
  communityMixes: MixState[];
}

export function EmbedModal({
  isOpen,
  onClose,
  onCopied,
  kind,
  track,
  mix,
  savedTracks = [],
  communityTracks,
  communityMixes,
}: EmbedModalProps) {
  const [embedUrl, setEmbedUrl] = useState('');
  const [snippet, setSnippet] = useState('');
  const [isCommunityShortLink, setIsCommunityShortLink] = useState(false);
  const [copied, setCopied] = useState(false);
  const [hasTrackLength, setHasTrackLength] = useState(false);
  const [trackLengthMinutes, setTrackLengthMinutes] = useState(DEFAULT_TRACK_LENGTH_MINUTES);

  const itemName = kind === 'track' ? (track?.name || 'Track') : (mix?.name || 'Mix');
  const effectiveTrackLength = hasTrackLength
    ? Math.max(MIN_TRACK_LENGTH_MINUTES, Math.min(MAX_TRACK_LENGTH_MINUTES, Math.round(trackLengthMinutes)))
    : undefined;

  const resetKey = `${isOpen}:${track?.id ?? ''}`;
  const [prevResetKey, setPrevResetKey] = useState(resetKey);
  if (resetKey !== prevResetKey) {
    setPrevResetKey(resetKey);
    if (!isOpen) {
      setHasTrackLength(false);
      setTrackLengthMinutes(DEFAULT_TRACK_LENGTH_MINUTES);
    }
  }

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    async function generate() {
      const origin = window.location.origin;
      if (kind === 'track' && track) {
        const res = await buildTrackEmbedUrl(track, communityTracks, origin, effectiveTrackLength);
        if (!cancelled) {
          setCopied(false);
          setEmbedUrl(res.url);
          setIsCommunityShortLink(res.isCommunityShortLink);
          setSnippet(buildIframeSnippet(res.url, track.name));
        }
      } else if (kind === 'mix' && mix) {
        const res = await buildMixEmbedUrl(mix, savedTracks, communityMixes, communityTracks, origin);
        if (!cancelled) {
          setCopied(false);
          setEmbedUrl(res.url);
          setIsCommunityShortLink(res.isCommunityShortLink);
          setSnippet(buildIframeSnippet(res.url, mix.name));
        }
      }
    }

    generate();
    return () => {
      cancelled = true;
    };
  }, [isOpen, kind, track, mix, savedTracks, communityTracks, communityMixes, effectiveTrackLength]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleCopy = async () => {
    if (!snippet) return;
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      onCopied?.();
      setTimeout(() => setCopied(false), 2000);
    } catch (err) {
      console.error('Failed to copy embed snippet:', err);
    }
  };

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

        <section className="welcome-panel">
          <h2 className="welcome-title">{kind === 'track' ? 'Embed track' : 'Embed mix'}</h2>

          <div className="embed-modal-section">
            <div className="embed-modal-label">Preview</div>
            <div className="embed-preview-frame-wrap">
              {embedUrl && (
                <iframe
                  src={embedUrl}
                  title={`Doom Loop — ${itemName}`}
                  className="embed-preview-iframe"
                  allow="autoplay"
                />
              )}
            </div>
          </div>

          {kind === 'track' && (
            <div className="embed-modal-section">
              <div className="embed-modal-label">Track length</div>
              <div className="segmented-control" style={{ marginTop: 0 }}>
                <button
                  type="button"
                  className={`segment-btn ${!hasTrackLength ? 'active' : ''}`}
                  onClick={() => setHasTrackLength(false)}
                >
                  Infinite
                </button>
                <button
                  type="button"
                  className={`segment-btn ${hasTrackLength ? 'active' : ''}`}
                  onClick={() => setHasTrackLength(true)}
                >
                  Fixed
                </button>
              </div>
              {hasTrackLength && (
                <Slider
                  min={Math.log10(MIN_TRACK_LENGTH_MINUTES)}
                  max={Math.log10(MAX_TRACK_LENGTH_MINUTES)}
                  step="0.01"
                  value={Math.log10(trackLengthMinutes)}
                  onChange={(e) => setTrackLengthMinutes(Math.pow(10, parseFloat(e.target.value)))}
                  aria-label="Track length"
                  displayValue={formatTrackLength(trackLengthMinutes)}
                  formatValue={(v) => formatTrackLength(Math.pow(10, v))}
                  style={{ width: '100%' }}
                />
              )}
              <p className="embed-modal-hint">
                {hasTrackLength
                  ? 'Mix-specific group settings (Start, End, Fade) are active for this track length.'
                  : 'Plays indefinitely. Set a fixed length to enable mix-specific group settings.'}
              </p>
            </div>
          )}

          <div className="embed-modal-section">
            <div className="embed-modal-label">Embed code (HTML)</div>
            <textarea
              className="embed-code-textarea"
              readOnly
              value={snippet}
              onClick={(e) => e.currentTarget.select()}
              aria-label="Embed HTML code"
              rows={4}
            />
            <p className="embed-modal-hint">
              {isCommunityShortLink
                ? 'Uses a short link to this community release.'
                : `Your ${kind} data is compressed directly into the URL so it plays on any website without an account.`}
            </p>
          </div>

          <div className="welcome-actions">
            <button
              type="button"
              className="create-track-btn"
              onClick={handleCopy}
              disabled={!snippet}
            >
              {copied ? 'Copied!' : 'Copy embed code'}
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
