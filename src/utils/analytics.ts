import type { MixState, TrackState } from '../types';

/**
 * GoatCounter endpoint. Update this (or set VITE_GOATCOUNTER_ENDPOINT) to match
 * your GoatCounter site code, e.g. https://doomloop.goatcounter.com/count
 */
const GOATCOUNTER_ENDPOINT =
  import.meta.env.VITE_GOATCOUNTER_ENDPOINT || 'https://doomloop.goatcounter.com/count';

const GOATCOUNTER_SCRIPT_URL = 'https://gc.zgo.at/count.js';
const OPT_OUT_KEY = 'skipgc'; // GoatCounter's standard per-device opt-out key

interface GoatCounterVars {
  path: string;
  title?: string;
  event?: boolean;
}

declare global {
  interface Window {
    goatcounter?: {
      no_onload?: boolean;
      count?: (vars: GoatCounterVars) => void;
    };
  }
}

let scriptLoaded = false;
let scriptLoading = false;
let pendingOptOutToast: 'disabled' | 'enabled' | null = null;
const pendingQueue: GoatCounterVars[] = [];
const sessionPlayedKeys = new Set<string>();

function isLocalOrPrivateHost(hostname: string): boolean {
  if (!hostname) return true;
  if (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '::1' ||
    hostname === '[::1]' ||
    hostname === '0.0.0.0' ||
    hostname.endsWith('.local')
  ) {
    return true;
  }
  // RFC 1918 private LAN ranges (e.g. testing on phone over local Wi-Fi)
  if (
    /^10\./.test(hostname) ||
    /^192\.168\./.test(hostname) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostname)
  ) {
    return true;
  }
  return false;
}

export function isAnalyticsOptedOut(): boolean {
  try {
    return localStorage.getItem(OPT_OUT_KEY) === 't';
  } catch {
    return false;
  }
}

export function isAnalyticsEnabled(): boolean {
  if (import.meta.env.DEV) return false;
  if (typeof window === 'undefined') return false;
  if (isLocalOrPrivateHost(window.location.hostname)) return false;
  if (isAnalyticsOptedOut()) return false;
  return true;
}

/**
 * Checks for `?no-track=1` or `?no-track=0` in either the query string, hash
 * query string, or React Router's `location.search` so you can easily opt out
 * your own devices (including mobile) without opening DevTools. Normal visitors
 * never have anything written to storage.
 */
export function handleAnalyticsOptOutFromUrl(routerSearch?: string): 'disabled' | 'enabled' | null {
  if (typeof window === 'undefined') return null;

  const searchParams = new URLSearchParams(window.location.search);
  const routerParams = routerSearch ? new URLSearchParams(routerSearch) : null;
  const hashQueryIdx = window.location.hash.indexOf('?');
  const hashParams =
    hashQueryIdx !== -1
      ? new URLSearchParams(window.location.hash.slice(hashQueryIdx + 1))
      : null;

  const flag =
    routerParams?.get('no-track') ??
    searchParams.get('no-track') ??
    hashParams?.get('no-track');

  if (flag === '1' || flag === 'true') {
    try {
      localStorage.setItem(OPT_OUT_KEY, 't');
    } catch {
      // Ignore storage errors
    }
    pendingQueue.length = 0;
    return 'disabled';
  }
  if (flag === '0' || flag === 'false') {
    try {
      localStorage.removeItem(OPT_OUT_KEY);
    } catch {
      // Ignore storage errors
    }
    return 'enabled';
  }
  return null;
}

export function consumePendingOptOutToast(): 'disabled' | 'enabled' | null {
  const val = pendingOptOutToast;
  pendingOptOutToast = null;
  return val;
}

// Capture `?no-track=1` / `?no-track=0` immediately at module load, BEFORE
// React Router's `<Route path="/" element={<Navigate to="/tracks" replace />} />`
// strips the query string from `#/?no-track=1`.
pendingOptOutToast = handleAnalyticsOptOutFromUrl();

function flushQueue() {
  if (!window.goatcounter?.count) return;
  while (pendingQueue.length > 0) {
    const next = pendingQueue.shift();
    if (next) {
      try {
        window.goatcounter.count(next);
      } catch {
        // Fail silently
      }
    }
  }
}

export function initAnalytics() {
  if (!isAnalyticsEnabled() || scriptLoaded || scriptLoading) return;
  scriptLoading = true;

  // Disable auto pageview so HashRouter route changes are tracked explicitly
  window.goatcounter = {
    ...(window.goatcounter || {}),
    no_onload: true,
  };

  const script = document.createElement('script');
  script.async = true;
  script.src = GOATCOUNTER_SCRIPT_URL;
  script.setAttribute('data-goatcounter', GOATCOUNTER_ENDPOINT);
  script.onload = () => {
    scriptLoaded = true;
    scriptLoading = false;
    flushQueue();
  };
  script.onerror = () => {
    // Blocked by ad-blocker or offline: fail silently and clear queue
    scriptLoading = false;
    pendingQueue.length = 0;
  };
  document.head.appendChild(script);
}

function sendHit(vars: GoatCounterVars) {
  if (!isAnalyticsEnabled()) return;
  if (!scriptLoaded && !scriptLoading) {
    initAnalytics();
  }
  if (window.goatcounter?.count) {
    try {
      window.goatcounter.count(vars);
    } catch {
      // Fail silently
    }
  } else if (pendingQueue.length < 20) {
    pendingQueue.push(vars);
  }
}

/**
 * Tracks a normalized HashRouter pageview without leaking private user track/mix IDs
 * or encoded `?d=...` share payloads.
 */
export function trackPageView(
  pathname: string,
  communityTracks: TrackState[],
  communityMixes: MixState[]
) {
  if (!isAnalyticsEnabled()) return;

  let normalized = pathname || '/';

  if (normalized.startsWith('/tracks/')) {
    const id = decodeURIComponent(normalized.slice('/tracks/'.length));
    const isCommunity = communityTracks.some(t => t.id === id);
    normalized = isCommunity ? `/tracks/${id}` : '/tracks/custom';
  } else if (normalized.startsWith('/mixes/')) {
    const id = decodeURIComponent(normalized.slice('/mixes/'.length));
    const isCommunity = communityMixes.some(m => m.id === id);
    normalized = isCommunity ? `/mixes/${id}` : '/mixes/custom';
  } else if (normalized.startsWith('/embed/')) {
    const rest = normalized.slice('/embed/'.length);
    if (rest.startsWith('community/')) {
      normalized = `/embed/${rest}`;
    } else if (rest.startsWith('track')) {
      normalized = '/embed/track';
    } else if (rest.startsWith('mix')) {
      normalized = '/embed/mix';
    } else {
      normalized = '/embed';
    }
  }

  sendHit({ path: normalized });
}

export type PlaybackSource =
  | 'community-list'
  | 'community-detail'
  | 'community-mix-track'
  | 'embed'
  | 'embed-mix-track'
  | 'library'
  | 'library-mix-track';

export function getPlaybackSourceForPath(pathname: string): 'community-list' | 'community-detail' | 'library' {
  if (pathname === '/community/tracks' || pathname === '/community/mixes') {
    return 'community-list';
  }
  if (pathname.startsWith('/community/tracks/') || pathname.startsWith('/community/mixes/')) {
    return 'community-detail';
  }
  return 'library';
}

/**
 * Tracks a track or mix play event (deduplicated once per source+item per session).
 * Only community track/mix IDs and names are sent; user-created items are
 * bucketed anonymously as `custom`.
 */
export function trackPlayback(params: {
  kind: 'track' | 'mix';
  id: string;
  name: string;
  isCommunity: boolean;
  source: PlaybackSource;
}) {
  if (!isAnalyticsEnabled()) return;

  const targetId = params.isCommunity ? params.id : 'custom';
  const key = `${params.source}:${params.kind}:${targetId}`;

  if (sessionPlayedKeys.has(key)) return;
  sessionPlayedKeys.add(key);

  const isMixTrack =
    params.source === 'community-mix-track' ||
    params.source === 'embed-mix-track' ||
    params.source === 'library-mix-track';

  const path = isMixTrack
    ? `play/${params.source}/${targetId}`
    : `play/${params.source}/${params.kind}/${targetId}`;

  const label = params.isCommunity
    ? params.name
    : params.kind === 'mix'
      ? 'Custom Mix'
      : 'Custom Track';

  const kindLabel = isMixTrack ? 'Mix Track' : params.kind === 'mix' ? 'Mix' : 'Track';

  sendHit({
    path,
    title: `Play ${kindLabel} (${params.source}): ${label}`,
    event: true,
  });
}
