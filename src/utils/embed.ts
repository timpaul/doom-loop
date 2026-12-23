import type { MixState, TrackState } from '../types';

export interface EmbeddedMixPayload {
  type: 'doom-loop-mix';
  mix: MixState;
  tracks: TrackState[];
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function encodeEmbedPayload(payload: unknown): Promise<string> {
  const json = JSON.stringify(payload);
  const inputBytes = new TextEncoder().encode(json);

  if (typeof CompressionStream !== 'undefined') {
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    writer.write(inputBytes);
    writer.close();
    const compressedBuffer = await new Response(cs.readable).arrayBuffer();
    return 'z.' + bytesToBase64Url(new Uint8Array(compressedBuffer));
  }

  return 'j.' + bytesToBase64Url(inputBytes);
}

export async function decodeEmbedPayload<T>(encoded: string): Promise<T> {
  if (encoded.startsWith('z.')) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('This browser does not support gzip decompression for embedded tracks.');
    }
    const compressedBytes = base64UrlToBytes(encoded.slice(2));
    const ds = new DecompressionStream('gzip');
    const writer = ds.writable.getWriter();
    writer.write(new Uint8Array(compressedBytes));
    writer.close();
    const decompressedText = await new Response(ds.readable).text();
    return JSON.parse(decompressedText) as T;
  }

  const raw = encoded.startsWith('j.') ? encoded.slice(2) : encoded;
  const bytes = base64UrlToBytes(raw);
  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text) as T;
}

export async function buildTrackEmbedUrl(
  track: TrackState,
  communityTracks: TrackState[],
  origin: string,
  lengthMinutes?: number
): Promise<{ url: string; isCommunityShortLink: boolean }> {
  const validLength =
    lengthMinutes !== undefined && Number.isFinite(lengthMinutes) && lengthMinutes > 0
      ? Math.round(lengthMinutes * 100) / 100
      : undefined;

  const commMatch = communityTracks.find(t => t.id === track.id);
  if (commMatch && JSON.stringify(commMatch) === JSON.stringify(track)) {
    const lengthQuery = validLength !== undefined ? `?length=${validLength}` : '';
    return {
      url: `${origin}/#/embed/track/${encodeURIComponent(track.id)}${lengthQuery}`,
      isCommunityShortLink: true,
    };
  }

  const encoded = await encodeEmbedPayload(track);
  const lengthParam = validLength !== undefined ? `&length=${validLength}` : '';
  return {
    url: `${origin}/#/embed/track?d=${encoded}${lengthParam}`,
    isCommunityShortLink: false,
  };
}

export async function buildMixEmbedUrl(
  mix: MixState,
  savedTracks: TrackState[],
  communityMixes: MixState[],
  communityTracks: TrackState[],
  origin: string
): Promise<{ url: string; isCommunityShortLink: boolean }> {
  const trackIdsInMix = new Set(mix.items.map(item => item.trackId));
  const bundledTracks = Array.from(trackIdsInMix)
    .map(tid => savedTracks.find(t => t.id === tid) || communityTracks.find(t => t.id === tid))
    .filter((t): t is TrackState => Boolean(t));

  const commMix = communityMixes.find(m => m.id === mix.id);
  if (commMix && JSON.stringify(commMix) === JSON.stringify(mix)) {
    const allTracksMatchCommunity = bundledTracks.every(t => {
      const ct = communityTracks.find(c => c.id === t.id);
      return Boolean(ct && JSON.stringify(ct) === JSON.stringify(t));
    });
    if (allTracksMatchCommunity) {
      return {
        url: `${origin}/#/embed/mix/${encodeURIComponent(mix.id)}`,
        isCommunityShortLink: true,
      };
    }
  }

  const payload: EmbeddedMixPayload = {
    type: 'doom-loop-mix',
    mix,
    tracks: bundledTracks,
  };
  const encoded = await encodeEmbedPayload(payload);
  return {
    url: `${origin}/#/embed/mix?d=${encoded}`,
    isCommunityShortLink: false,
  };
}

export function buildIframeSnippet(url: string, title: string, height = 84): string {
  const safeTitle = title.replace(/"/g, '&quot;');
  return `<iframe src="${url}" title="Doom Loop — ${safeTitle}" width="100%" height="${height}" style="border: 0; border-radius: 12px; max-width: 600px; background: transparent;" allow="autoplay" loading="lazy"></iframe>`;
}
