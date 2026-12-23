import { useEffect, useRef, useState, useCallback } from 'react';
import { audioManager } from '../audio/AudioManager';
import { mixPlayer } from '../audio/MixPlayer';
import { COMMUNITY_MIXES, COMMUNITY_TRACKS } from '../state/AppContext';
import { getMaxCrossFadeMinutes, migrateSound, type MixState, type TrackState } from '../types';
import { decodeEmbedPayload, type EmbeddedMixPayload } from '../utils/embed';
import { trackPlayback } from '../utils/analytics';

const PlayIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M8 5v14l11-7z" />
  </svg>
);

const PauseIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
  </svg>
);

const PrevIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M6 6h2v12H6zm3.5 6 8.5 6V6z" />
  </svg>
);

const NextIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z" />
  </svg>
);

function formatTrackByline(track: Pick<TrackState, 'author' | 'ai'>): string | null {
  const aiSuffix = track.ai === 'all' || track.ai === 'some' ? '(+AI)' : '';
  const author = track.author?.trim();
  if (author && aiSuffix) return `${author} ${aiSuffix}`;
  if (author) return author;
  if (aiSuffix) return aiSuffix;
  return null;
}

function formatDurationColon(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function getMixDurationSeconds(mix: MixState): number {
  if (mixPlayer.currentMixId === mix.id && mixPlayer.mixDurationSec > 0) {
    return mixPlayer.mixDurationSec;
  }
  const N = mix.items.length;
  const crossfadeSec = Math.min(mix.crossFadeMinutes, getMaxCrossFadeMinutes(mix)) * 60;
  const fullTargetSec = mix.lengthMinutes * 60 + (N > 1 ? (N - 1) * crossfadeSec : 0);
  const isStopAfterActive = mix.shuffle && !mix.repeat && mix.stopAfter !== undefined && mix.stopAfter < N;
  if (isStopAfterActive && N > 0) {
    const effectiveStopAfter = Math.max(1, Math.min(mix.stopAfter!, N));
    const avgItemSec = fullTargetSec / N;
    return effectiveStopAfter * avgItemSec - (effectiveStopAfter > 1 ? (effectiveStopAfter - 1) * crossfadeSec : 0);
  }
  return fullTargetSec;
}

type LoadedEmbed =
  | {
      kind: 'track';
      track: TrackState;
      playbackTrack: TrackState;
      syntheticMix: MixState;
      lengthMinutes?: number;
      communityId?: string;
      encodedData?: string;
    }
  | { kind: 'mix'; mix: MixState; tracks: TrackState[]; communityId?: string; encodedData?: string };

function parseEmbedHash(): { kind: 'track' | 'mix'; id?: string; data?: string; lengthMinutes?: number } | null {
  const rawHash = window.location.hash.replace(/^#/, '');
  const [pathPart, queryPart] = rawHash.split('?');
  const segments = pathPart.split('/').filter(Boolean);
  if (segments[0] !== 'embed') return null;
  const kind = segments[1];
  if (kind !== 'track' && kind !== 'mix') return null;
  const id = segments[2] ? decodeURIComponent(segments[2]) : undefined;
  const params = new URLSearchParams(queryPart || '');
  const data = params.get('d') || undefined;
  const rawLength = params.get('length');
  let lengthMinutes: number | undefined;
  if (rawLength !== null) {
    const parsed = parseFloat(rawLength);
    if (Number.isFinite(parsed) && parsed > 0) {
      lengthMinutes = parsed;
    }
  }
  return { kind, id, data, lengthMinutes };
}

export function EmbedPlayer() {
  const [embed, setEmbed] = useState<LoadedEmbed | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentItemIndex, setCurrentItemIndex] = useState(0);
  const [hasStarted, setHasStarted] = useState(false);
  const progressFillRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isPlaying || !embed) return;
    const timer = setTimeout(() => {
      if (embed.kind === 'track') {
        trackPlayback({
          kind: 'track',
          id: embed.communityId || embed.track.id,
          name: embed.track.name,
          isCommunity: !!embed.communityId,
          source: 'embed',
        });
      } else {
        trackPlayback({
          kind: 'mix',
          id: embed.communityId || embed.mix.id,
          name: embed.mix.name,
          isCommunity: !!embed.communityId,
          source: 'embed',
        });
      }
    }, 10000);
    return () => clearTimeout(timer);
  }, [isPlaying, embed]);

  // Track individual tracks that play for 10+ seconds inside an embedded mix
  useEffect(() => {
    if (!isPlaying || !embed || embed.kind !== 'mix') return;

    const secondsByItemId = new Map<string, number>();
    const reportedItemIds = new Set<string>();

    const interval = setInterval(() => {
      for (const item of mixPlayer.selectedMixItems) {
        if (!mixPlayer.isTrackPlaying(item.id) || reportedItemIds.has(item.id)) continue;
        const nextSec = (secondsByItemId.get(item.id) ?? 0) + 2;
        secondsByItemId.set(item.id, nextSec);
        if (nextSec >= 10) {
          reportedItemIds.add(item.id);
          const commTrack = COMMUNITY_TRACKS.find(t => t.id === item.trackId);
          const track = commTrack || embed.tracks.find(t => t.id === item.trackId);
          if (track) {
            trackPlayback({
              kind: 'track',
              id: track.id,
              name: track.name,
              isCommunity: !!commTrack,
              source: 'embed-mix-track',
            });
          }
        }
      }
    }, 2000);

    return () => clearInterval(interval);
  }, [isPlaying, embed]);

  useEffect(() => {
    document.documentElement.classList.add('embed-mode');
    document.body.classList.add('embed-mode');
    return () => {
      document.documentElement.classList.remove('embed-mode');
      document.body.classList.remove('embed-mode');
    };
  }, []);

  useEffect(() => {
    let loadSeq = 0;

    async function load() {
      const seq = ++loadSeq;
      const parsed = parseEmbedHash();
      if (!parsed) {
        setError('Invalid embed URL.');
        return;
      }

      try {
        if (parsed.kind === 'track') {
          let track: TrackState | undefined;
          let communityId: string | undefined;

          if (parsed.data) {
            const raw = await decodeEmbedPayload<TrackState>(parsed.data);
            track = { ...raw, sounds: (raw.sounds || []).map(migrateSound) };
          } else if (parsed.id) {
            const comm = COMMUNITY_TRACKS.find(t => t.id === parsed.id);
            if (comm) {
              track = comm;
              communityId = comm.id;
            }
          }

          if (!track) {
            if (seq === loadSeq) setError('Track not found.');
            return;
          }

          const hasTrackLength = parsed.lengthMinutes !== undefined;
          const playbackTrack: TrackState = hasTrackLength
            ? track
            : {
                ...track,
                soundGroups: track.soundGroups?.map(g => ({
                  ...g,
                  startDelay: 0,
                  endPadding: 0,
                  fadeDuration: 0,
                })),
              };

          const syntheticMix: MixState = {
            id: `embed-track-${track.id}`,
            name: track.name,
            items: [{ id: `embed-item-${track.id}`, trackId: track.id, weight: 1 }],
            lengthMinutes: parsed.lengthMinutes ?? 60,
            crossFadeMinutes: 0,
            fadeInMinutes: 0,
            fadeOutMinutes: 0,
            repeat: !hasTrackLength,
            shuffle: false,
            spread: 0,
          };

          if (seq === loadSeq) {
            setError(null);
            setIsPlaying(false);
            setHasStarted(false);
            setEmbed({
              kind: 'track',
              track,
              playbackTrack,
              syntheticMix,
              lengthMinutes: parsed.lengthMinutes,
              communityId,
              encodedData: parsed.data,
            });
          }
        } else {
          let mix: MixState | undefined;
          let tracks: TrackState[] = [];
          let communityId: string | undefined;

          if (parsed.data) {
            const payload = await decodeEmbedPayload<EmbeddedMixPayload>(parsed.data);
            if (payload && payload.mix) {
              mix = payload.mix;
              tracks = (payload.tracks || []).map(t => ({
                ...t,
                sounds: (t.sounds || []).map(migrateSound),
              }));
            }
          } else if (parsed.id) {
            const commMix = COMMUNITY_MIXES.find(m => m.id === parsed.id);
            if (commMix) {
              mix = commMix;
              tracks = COMMUNITY_TRACKS;
              communityId = commMix.id;
            }
          }

          if (!mix) {
            if (seq === loadSeq) setError('Mix not found.');
            return;
          }

          if (seq === loadSeq) {
            setError(null);
            setIsPlaying(false);
            setHasStarted(false);
            setEmbed({ kind: 'mix', mix, tracks, communityId, encodedData: parsed.data });
          }
        }
      } catch (err) {
        console.error('Failed to decode embed payload:', err);
        if (seq === loadSeq) setError('Could not load embedded player.');
      }
    }

    load();
    window.addEventListener('hashchange', load);
    return () => {
      loadSeq++;
      window.removeEventListener('hashchange', load);
    };
  }, []);

  // Load into MixPlayer once resolved
  useEffect(() => {
    if (!embed) return;
    if (embed.kind === 'track') {
      mixPlayer.loadMix(embed.syntheticMix, [embed.playbackTrack]);
    } else {
      mixPlayer.loadMix(embed.mix, embed.tracks);
    }

    const handleEnded = () => {
      setIsPlaying(false);
      audioManager.setPlaybackActive(false);
    };
    const handleSelectionChanged = () => {
      const items = mixPlayer.selectedMixItems;
      const playingIdx = items.findIndex(it => mixPlayer.isTrackPlaying(it.id));
      if (playingIdx !== -1) setCurrentItemIndex(playingIdx);
    };

    const handleRemotePause = () => {
      audioManager.setPlaybackActive(false);
      mixPlayer.pause();
      void audioManager.suspendContext();
      setIsPlaying(false);
    };
    const handleRemotePlay = () => {
      audioManager.setPlaybackActive(true);
      void audioManager.resumeContext();
      mixPlayer.play();
      setIsPlaying(true);
      setHasStarted(true);
    };

    audioManager.setRemoteControlHandlers({
      onPlay: handleRemotePlay,
      onPause: handleRemotePause,
    });
    window.addEventListener('mix-ended', handleEnded);
    window.addEventListener('mix-selection-changed', handleSelectionChanged);

    return () => {
      audioManager.setRemoteControlHandlers(null);
      window.removeEventListener('mix-ended', handleEnded);
      window.removeEventListener('mix-selection-changed', handleSelectionChanged);
      mixPlayer.stop();
      audioManager.setPlaybackActive(false);
    };
  }, [embed]);

  // Keep active mix item index synced during playback
  useEffect(() => {
    if (!embed || embed.kind !== 'mix' || !isPlaying) return;
    const interval = setInterval(() => {
      const items = mixPlayer.selectedMixItems.length > 0 ? mixPlayer.selectedMixItems : embed.mix.items;
      // Pick the latest active track during a crossfade so the label advances smoothly
      let activeIdx = -1;
      for (let i = 0; i < items.length; i++) {
        if (mixPlayer.isTrackPlaying(items[i].id)) {
          activeIdx = i;
        }
      }
      if (activeIdx !== -1) {
        setCurrentItemIndex(activeIdx);
      }
    }, 350);
    return () => clearInterval(interval);
  }, [embed, isPlaying]);

  const hasProgress = Boolean(
    embed && (embed.kind === 'mix' || (embed.kind === 'track' && embed.lengthMinutes !== undefined))
  );

  // Smooth progress bar for timed playback (mixes and fixed-length tracks)
  useEffect(() => {
    if (!hasProgress || !isPlaying) return;
    let raf = 0;
    const update = () => {
      const p = mixPlayer.getMixProgress();
      if (progressFillRef.current) {
        progressFillRef.current.style.width = `${p * 100}%`;
      }
      raf = requestAnimationFrame(update);
    };
    update();
    return () => cancelAnimationFrame(raf);
  }, [hasProgress, isPlaying]);

  const handleTogglePlay = useCallback(async () => {
    if (!embed) return;
    if (isPlaying) {
      mixPlayer.pause();
      audioManager.setPlaybackActive(false);
      setIsPlaying(false);
    } else {
      await audioManager.initialize();
      audioManager.setPlaybackActive(true);
      mixPlayer.play();
      setIsPlaying(true);
      setHasStarted(true);
    }
  }, [embed, isPlaying]);

  const handleShuttle = useCallback(async (delta: -1 | 1) => {
    if (!embed || embed.kind !== 'mix') return;
    const items = mixPlayer.selectedMixItems.length > 0 ? mixPlayer.selectedMixItems : embed.mix.items;
    if (items.length <= 1) return;

    const nextIdx = (currentItemIndex + delta + items.length) % items.length;
    const targetItem = items[nextIdx];
    if (!targetItem) return;

    await audioManager.initialize();
    audioManager.setPlaybackActive(true);
    if (!isPlaying) {
      mixPlayer.pendingSeekItemId = targetItem.id;
      mixPlayer.play();
      mixPlayer.seekToItem(targetItem.id);
      mixPlayer.pendingSeekItemId = null;
      setIsPlaying(true);
      setHasStarted(true);
    } else {
      mixPlayer.seekToItem(targetItem.id);
    }
    setCurrentItemIndex(nextIdx);
  }, [embed, currentItemIndex, isPlaying]);

  if (error) {
    return (
      <div className="embed-player-shell">
        <div className="track-list-item embed-player-card">
          <span className="embed-error-text">{error}</span>
        </div>
      </div>
    );
  }

  if (!embed) {
    return (
      <div className="embed-player-shell">
        <div className="track-list-item embed-player-card">
          <span className="embed-error-text">Loading…</span>
        </div>
      </div>
    );
  }

  let title = '';
  let subtitle = '';
  let canShuttle = false;
  let openHref = 'https://doomloop.cc';

  if (embed.kind === 'track') {
    title = embed.track.name;
    const byline = formatTrackByline(embed.track);
    const lengthLabel = embed.lengthMinutes !== undefined
      ? formatDurationColon(embed.lengthMinutes * 60)
      : '∞';
    subtitle = byline ? `${lengthLabel} · ${byline}` : `${lengthLabel} · Doom Loop`;
    if (embed.communityId) {
      openHref = `${window.location.origin}/#/community/tracks/${encodeURIComponent(embed.communityId)}`;
    } else if (embed.encodedData) {
      openHref = `${window.location.origin}/#/import/track?d=${embed.encodedData}`;
    }
  } else {
    title = embed.mix.name;
    const items = mixPlayer.selectedMixItems.length > 0 ? mixPlayer.selectedMixItems : embed.mix.items;
    canShuttle = items.length > 1;
    const activeItem = items[currentItemIndex] || items[0];
    const activeTrack = activeItem
      ? embed.tracks.find(t => t.id === activeItem.trackId)
      : undefined;
    const durationStr = formatDurationColon(getMixDurationSeconds(embed.mix));

    if (hasStarted && activeTrack) {
      subtitle = items.length > 1
        ? `${durationStr} · ${currentItemIndex + 1}/${items.length} · ${activeTrack.name}`
        : `${durationStr} · ${activeTrack.name}`;
    } else {
      subtitle = embed.mix.items.length > 0
        ? `${durationStr} · ${embed.mix.items.length} track${embed.mix.items.length !== 1 ? 's' : ''}`
        : `${durationStr} · Doom Loop`;
    }

    if (embed.communityId) {
      openHref = `${window.location.origin}/#/community/mixes/${encodeURIComponent(embed.communityId)}`;
    } else if (embed.encodedData) {
      openHref = `${window.location.origin}/#/import/mix?d=${embed.encodedData}`;
    }
  }

  return (
    <div className="embed-player-shell">
      <div className="track-list-item embed-player-card">
        <div className="track-list-item-main embed-player-main">
          <button
            type="button"
            className={`track-play-btn ${isPlaying ? 'active' : ''}`}
            onClick={handleTogglePlay}
            aria-label={isPlaying ? 'Pause' : 'Play'}
          >
            <div className="track-play-icon-circle">
              {isPlaying ? <PauseIcon /> : <PlayIcon />}
            </div>
          </button>

          <div className="embed-player-meta">
            <a
              href={openHref}
              target="_blank"
              rel="noopener noreferrer"
              className="track-item-name embed-player-title embed-title-link"
              title={`Open ${title} in Doom Loop`}
            >
              {title}
            </a>
            <span className="embed-player-subtitle">{subtitle}</span>
          </div>
        </div>

        <div className="embed-player-controls">
          {canShuttle && (
            <>
              <button
                type="button"
                className="icon-btn embed-shuttle-btn"
                onClick={() => handleShuttle(-1)}
                aria-label="Previous track"
                title="Previous track"
              >
                <PrevIcon />
              </button>
              <button
                type="button"
                className="icon-btn embed-shuttle-btn"
                onClick={() => handleShuttle(1)}
                aria-label="Next track"
                title="Next track"
              >
                <NextIcon />
              </button>
            </>
          )}
          <a
            href={openHref}
            target="_blank"
            rel="noopener noreferrer"
            className="icon-btn embed-brand-link"
            aria-label="Open in Doom Loop"
            title="Doom Loop"
          >
            <img
              src={`${import.meta.env.BASE_URL}grid-icon.png`}
              alt="Doom Loop"
              className="embed-brand-icon"
            />
          </a>
        </div>

        {hasProgress && (
          <div className={`playback-progress embed-progress ${isPlaying ? 'visible' : ''}`} aria-hidden="true">
            <div className="playback-progress-fill" ref={progressFillRef} />
          </div>
        )}
      </div>
    </div>
  );
}
