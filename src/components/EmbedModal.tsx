import { useEffect, useState } from 'react';
import type { MixState, TrackState } from '../types';
import {
  buildIframeSnippet,
  buildMixEmbedUrl,
  buildTrackEmbedUrl,
} from '../utils/embed';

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

  const itemName = kind === 'track' ? (track?.name || 'Track') : (mix?.name || 'Mix');

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    async function generate() {
      const origin = window.location.origin;
      if (kind === 'track' && track) {
        const res = await buildTrackEmbedUrl(track, communityTracks, origin);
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
  }, [isOpen, kind, track, mix, savedTracks, communityTracks, communityMixes]);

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
      <div className="modal-track-list embed-modal-content" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div style={{ width: '40px' }} />
          <h2 className="modal-title">{kind === 'track' ? 'Embed track' : 'Embed mix'}</h2>
          <button type="button" className="modal-close-btn" onClick={onClose} aria-label="Close modal">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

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

        <div className="modal-actions" style={{ marginTop: '16px' }}>
          <button
            type="button"
            className="create-track-btn"
            onClick={handleCopy}
            disabled={!snippet}
          >
            {copied ? 'Copied!' : 'Copy embed code'}
          </button>
        </div>
      </div>
    </div>
  );
}
