#!/usr/bin/env node
/**
 * Doom Loop Community Submission Reviewer
 *
 * Checks submitted track/mix JSON files against the existing Community library
 * (and presets) for:
 *  - Schema & audio sanity (valid structure, audible, non-default)
 *  - Exact duplicates (canonical hash ignoring cosmetic metadata)
 *  - Structural similarity (sound & track similarity score to flag uncredited remixes)
 *  - Complexity snapshot (flags bare single-tone/default sketches)
 *  - Extracted user-facing strings (for quick moderation scan)
 *
 * Usage:
 *   node scripts/review-community-submission.mjs [--markdown] <file1.json> [file2.json ...]
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const COMMUNITY_DIR = path.join(REPO_ROOT, 'src', 'audio', 'community');
const PRESETS_DIR = path.join(REPO_ROOT, 'src', 'audio', 'presets');

const VALID_SOURCE_TYPES = new Set(['tone', 'noise', 'fm', 'metal', 'pluck', 'kick', 'gong']);
const PITCH_CLASS_SEMITONES = {
  C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11,
};
const NOTE_REGEX = /^([A-G])([#b]*)(-?\d+)?$/;

// Mirrors DEFAULT_SOUND in src/types.ts
const DEFAULT_SOUND = {
  sourceType: 'tone',
  noiseColor: 'brown',
  playMode: 'chord',
  arpPattern: 'up-down',
  oscillatorType: 'sine',
  fmHarmonicity: 1,
  fmModulationIndex: 10,
  metalHarmonicity: 5.1,
  metalResonance: 4000,
  pluckAttackNoise: 0.1,
  pluckResonance: 0.9,
  pluckDampening: 4000,
  kickPitchDecay: 0.05,
  kickOctaves: 10,
  gongMode: 'tap',
  gongBrightness: 0.45,
  seqLengthScale: 'minute',
  seqLengthRate: 30,
  slack: 0,
  chance: 1,
  dynamics: 0,
  detune: 0,
  envAttack: 0.5,
  envDecay: 0.1,
  envSustain: 1.0,
  envRelease: 2.0,
  noteLengthRatio: 1.0,
  volume: 0.25,
  pan: 0,
  filterFreq: 20000,
  filterQ: 1,
  lowCutFreq: 20,
  volLfoType: 'sine',
  volLfoRate: 30,
  volLfoDepth: 0,
  panLfoType: 'sine',
  panLfoRate: 30,
  panLfoDepth: 0,
  autoFilterType: 'sine',
  autoFilterRate: 30,
  autoFilterBaseFreq: 20000,
  autoFilterOctaves: 0,
  detuneLfoType: 'sine',
  detuneLfoRate: 30,
  detuneLfoDepth: 0,
  reverbAmount: 0,
  granulatorAmount: 0,
  delayAmount: 0,
  delayTime: 0.25,
  delayFeedback: 0.5,
  chorusAmount: 0,
  distortionAmount: 0,
  chebyshevAmount: 0,
};

// Continuous parameters and their approximate ranges for similarity distance.
// `sparse: true` means 0 is the unused default — only compare when at least one sound uses it.
const NUMERIC_PARAMS = [
  ['envAttack', 10, false, false],
  ['envDecay', 10, false, false],
  ['envSustain', 1, false, false],
  ['envRelease', 10, false, false],
  ['noteLengthRatio', 1, false, false],
  ['volume', 1, false, false],
  ['pan', 2, false, false],
  ['filterFreq', 20000, true, false],
  ['filterQ', 20, false, false],
  ['lowCutFreq', 2000, true, true],
  ['seqLengthRate', 120, true, false],
  ['slack', 1, false, true],
  ['chance', 1, false, false],
  ['dynamics', 1, false, true],
  ['volLfoDepth', 1, false, true],
  ['volLfoRate', 120, true, true],
  ['panLfoDepth', 1, false, true],
  ['panLfoRate', 120, true, true],
  ['autoFilterBaseFreq', 20000, true, true],
  ['autoFilterOctaves', 10, false, true],
  ['autoFilterRate', 120, true, true],
  ['detuneLfoDepth', 1, false, true],
  ['reverbAmount', 1, false, true],
  ['granulatorAmount', 1, false, true],
  ['delayAmount', 1, false, true],
  ['chorusAmount', 1, false, true],
  ['distortionAmount', 1, false, true],
  ['chebyshevAmount', 1, false, true],
];

const TRACK_BUS_PARAMS = [
  ['gain', 2],
  ['transpose', 24],
  ['spatialize', 2],
  ['stereoWidth', 2],
  ['glue', 1],
  ['fog', 1],
  ['drift', 1],
  ['fripp', 1],
  ['reverbDecay', 20],
  ['granulatorDensity', 1],
  ['granulatorSpray', 1],
  ['granulatorShimmer', 1],
  ['granulatorReverse', 1],
  ['granulatorFeedback', 1],
];

function noteToMidi(rawNote, fallbackOctave = 3) {
  if (typeof rawNote !== 'string') return null;
  const m = NOTE_REGEX.exec(rawNote.trim());
  if (!m) return null;
  let semitone = PITCH_CLASS_SEMITONES[m[1]];
  if (semitone === undefined) return null;
  for (const ch of m[2]) {
    if (ch === '#') semitone += 1;
    else if (ch === 'b') semitone -= 1;
  }
  const octave = m[3] !== undefined ? parseInt(m[3], 10) : fallbackOctave;
  return (octave + 1) * 12 + semitone;
}

function normalizeStepConfigs(sound) {
  if (Array.isArray(sound.stepConfigs) && sound.stepConfigs.length > 0) {
    return sound.stepConfigs.map((cfg) => {
      const oct = typeof cfg?.octave === 'number' ? cfg.octave : 3;
      const notes = Array.isArray(cfg?.activeNotes) ? cfg.activeNotes : [];
      const midis = [...new Set(notes.map((n) => noteToMidi(n, oct)).filter((v) => v !== null))].sort((a, b) => a - b);
      return midis;
    });
  }
  if (Array.isArray(sound.activeNotes)) {
    const oct = typeof sound.octave === 'number' ? sound.octave : 3;
    const midis = [...new Set(sound.activeNotes.map((n) => noteToMidi(n, oct)).filter((v) => v !== null))].sort((a, b) => a - b);
    return Array.from({ length: 8 }, () => midis);
  }
  // Default C major (CM/G) chord at octave 4 (C4=60, E4=64, G4=67)
  return Array.from({ length: 8 }, () => [60, 64, 67]);
}

function normalizeStepRatios(sound) {
  if (Array.isArray(sound.stepRatios) && sound.stepRatios.length > 0) {
    return sound.stepRatios.map((r) => (r === null || r === undefined ? null : r === '-' ? '-' : Number(r)));
  }
  return [null, null, null, null, null, null, null, null];
}

function normalizeSound(raw) {
  const s = { ...DEFAULT_SOUND, ...(raw || {}) };
  return {
    ...s,
    _steps: normalizeStepConfigs(s),
    _ratios: normalizeStepRatios(s),
  };
}

function sha256(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function roundNum(v) {
  if (typeof v !== 'number' || Number.isNaN(v)) return 0;
  return Math.round(v * 1000) / 1000;
}

function canonicalSoundPayload(raw) {
  const s = normalizeSound(raw);
  const payload = {
    sourceType: s.sourceType,
    oscillatorType: s.sourceType === 'tone' ? s.oscillatorType : null,
    noiseColor: s.sourceType === 'noise' ? s.noiseColor : null,
    playMode: s.playMode,
    arpPattern: s.playMode === 'arp' ? s.arpPattern : null,
    steps: s._steps,
    ratios: s._ratios,
  };
  for (const [key] of NUMERIC_PARAMS) {
    payload[key] = roundNum(s[key] ?? DEFAULT_SOUND[key] ?? 0);
  }
  // Source-specific params
  if (s.sourceType === 'fm') {
    payload.fmHarmonicity = roundNum(s.fmHarmonicity);
    payload.fmModulationIndex = roundNum(s.fmModulationIndex);
  } else if (s.sourceType === 'metal') {
    payload.metalHarmonicity = roundNum(s.metalHarmonicity);
    payload.metalResonance = roundNum(s.metalResonance);
  } else if (s.sourceType === 'pluck') {
    payload.pluckAttackNoise = roundNum(s.pluckAttackNoise);
    payload.pluckResonance = roundNum(s.pluckResonance);
    payload.pluckDampening = roundNum(s.pluckDampening);
  } else if (s.sourceType === 'kick') {
    payload.kickPitchDecay = roundNum(s.kickPitchDecay);
    payload.kickOctaves = roundNum(s.kickOctaves);
  } else if (s.sourceType === 'gong') {
    payload.gongMode = s.gongMode;
    payload.gongBrightness = roundNum(s.gongBrightness);
  }
  return payload;
}

function canonicalTrackHash(track) {
  const sounds = Array.isArray(track.sounds) ? track.sounds : [];
  const soundHashes = sounds.map((s) => sha256(canonicalSoundPayload(s))).sort();
  const bus = {};
  for (const [key] of TRACK_BUS_PARAMS) {
    if (track[key] !== undefined) bus[key] = roundNum(track[key]);
  }
  return sha256({ bus, soundHashes });
}

function canonicalMixHash(mixPayload) {
  const tracks = Array.isArray(mixPayload.tracks) ? mixPayload.tracks : [];
  const trackMap = new Map(tracks.map((t) => [t.id, canonicalTrackHash(t)]));
  const items = Array.isArray(mixPayload.mix?.items) ? mixPayload.mix.items : [];
  const ordered = items.map((it) => ({
    trackHash: trackMap.get(it.trackId) || null,
    weight: roundNum(it.weight ?? 1),
  }));
  return sha256({
    lengthMinutes: roundNum(mixPayload.mix?.lengthMinutes ?? 5),
    shuffle: Boolean(mixPayload.mix?.shuffle),
    repeat: Boolean(mixPayload.mix?.repeat),
    fadeInMinutes: roundNum(mixPayload.mix?.fadeInMinutes ?? 0),
    fadeOutMinutes: roundNum(mixPayload.mix?.fadeOutMinutes ?? 0),
    crossFadeMinutes: roundNum(mixPayload.mix?.crossFadeMinutes ?? 0),
    ordered,
  });
}

function jaccardSet(a, b) {
  if (a.size === 0 && b.size === 0) return 1;
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

function getActiveStepIndices(ratios) {
  const hasAnyNumeric = ratios.some((r) => typeof r === 'number' && r > 0);
  if (!hasAnyNumeric) return [0]; // continuous sound plays step 0
  const indices = [];
  ratios.forEach((r, idx) => {
    if (typeof r === 'number' && r > 0) indices.push(idx);
  });
  return indices;
}

function toIntervals(midis) {
  if (midis.length === 0) return new Set();
  const root = midis[0];
  return new Set(midis.map((m) => m - root));
}

function paramSimilarity(valA, valB, range, isLog = false) {
  const a = typeof valA === 'number' && !Number.isNaN(valA) ? valA : 0;
  const b = typeof valB === 'number' && !Number.isNaN(valB) ? valB : 0;
  if (a === b) return 1;
  if (isLog) {
    const la = Math.log10(Math.max(1, a));
    const lb = Math.log10(Math.max(1, b));
    const maxL = Math.log10(Math.max(10, range));
    return Math.max(0, 1 - Math.abs(la - lb) / maxL);
  }
  return Math.max(0, 1 - Math.min(1, Math.abs(a - b) / range));
}

function soundSimilarity(rawA, rawB) {
  const a = normalizeSound(rawA);
  const b = normalizeSound(rawB);

  // 1. Source match (weight 0.25)
  let sourceScore = 0;
  if (a.sourceType === b.sourceType) {
    sourceScore = 0.6;
    if (a.sourceType === 'tone') {
      sourceScore += a.oscillatorType === b.oscillatorType ? 0.4 : 0;
    } else if (a.sourceType === 'noise') {
      sourceScore += a.noiseColor === b.noiseColor ? 0.4 : 0;
    } else {
      sourceScore += 0.4;
    }
  }

  // 2. Pitch & Sequencer fingerprint (weight 0.35; for noise, rhythm/sequencer only)
  let seqScore = 0;
  const ratioMatches = a._ratios.reduce((acc, r, i) => acc + (r === b._ratios[i] ? 1 : 0), 0) / 8;
  if (a.sourceType === 'noise' && b.sourceType === 'noise') {
    seqScore = ratioMatches;
  } else {
    const playModeScore = a.playMode === b.playMode ? 1 : 0;
    const actA = getActiveStepIndices(a._ratios);
    const actB = getActiveStepIndices(b._ratios);
    const maxSteps = Math.max(actA.length, actB.length, 1);
    let exactNoteSum = 0;
    let intervalSum = 0;
    for (let i = 0; i < maxSteps; i++) {
      const notesA = a._steps[actA[i % actA.length]] || [];
      const notesB = b._steps[actB[i % actB.length]] || [];
      exactNoteSum += jaccardSet(new Set(notesA), new Set(notesB));
      intervalSum += jaccardSet(toIntervals(notesA), toIntervals(notesB));
    }
    const pitchScore = 0.65 * (exactNoteSum / maxSteps) + 0.35 * (intervalSum / maxSteps);
    seqScore = 0.2 * playModeScore + 0.3 * ratioMatches + 0.5 * pitchScore;
  }

  // 3. Continuous synth/LFO/FX parameters (weight 0.30)
  // Skip sparse parameters that are at their unused default in both sounds.
  let paramSum = 0;
  let paramCount = 0;
  for (const [key, range, isLog, isSparse] of NUMERIC_PARAMS) {
    const valA = a[key] ?? DEFAULT_SOUND[key] ?? 0;
    const valB = b[key] ?? DEFAULT_SOUND[key] ?? 0;
    const defVal = DEFAULT_SOUND[key] ?? 0;
    if (isSparse && valA === defVal && valB === defVal) continue;
    paramSum += paramSimilarity(valA, valB, range, Boolean(isLog));
    paramCount++;
  }
  const numericScore = paramCount > 0 ? paramSum / paramCount : 1;

  return 0.25 * sourceScore + 0.45 * seqScore + 0.30 * numericScore;
}

function trackSimilarity(trackA, trackB) {
  const soundsA = Array.isArray(trackA.sounds) ? trackA.sounds : [];
  const soundsB = Array.isArray(trackB.sounds) ? trackB.sounds : [];
  if (soundsA.length === 0 || soundsB.length === 0) return 0;

  // Compute pairwise sound similarity matrix
  const matrix = soundsA.map((sa) => soundsB.map((sb) => soundSimilarity(sa, sb)));

  // Symmetric best-match average
  let sumA = 0;
  for (let i = 0; i < soundsA.length; i++) {
    sumA += Math.max(...matrix[i]);
  }
  let sumB = 0;
  for (let j = 0; j < soundsB.length; j++) {
    let best = 0;
    for (let i = 0; i < soundsA.length; i++) {
      if (matrix[i][j] > best) best = matrix[i][j];
    }
    sumB += best;
  }
  const soundMatchScore = 0.5 * (sumA / soundsA.length + sumB / soundsB.length);

  // Mild penalty for very different layer counts
  const countRatio = Math.min(soundsA.length, soundsB.length) / Math.max(soundsA.length, soundsB.length);
  const adjustedSounds = soundMatchScore * (0.85 + 0.15 * countRatio);

  // Track bus similarity
  let busSum = 0;
  let busCount = 0;
  for (const [key, range] of TRACK_BUS_PARAMS) {
    if (trackA[key] !== undefined || trackB[key] !== undefined) {
      busSum += paramSimilarity(trackA[key] ?? 0, trackB[key] ?? 0, range, false);
      busCount++;
    }
  }
  const busScore = busCount > 0 ? busSum / busCount : 1;

  return 0.9 * adjustedSounds + 0.1 * busScore;
}

const LEGACY_DEFAULT_SOUND = {
  ...DEFAULT_SOUND,
  stepConfigs: Array.from({ length: 8 }, () => ({
    activeNotes: ['C3', 'Eb3', 'G3', 'Bb3'],
    octave: 3,
  })),
};

function isDefaultLikeSound(raw) {
  return (
    soundSimilarity(raw, DEFAULT_SOUND) >= 0.985 ||
    soundSimilarity(raw, LEGACY_DEFAULT_SOUND) >= 0.985
  );
}

function analyzeTrackComplexity(track) {
  const sounds = Array.isArray(track.sounds) ? track.sounds : [];
  const activeSounds = sounds.filter((s) => !s.isMuted);
  const warnings = [];

  if (sounds.length === 0) {
    warnings.push('Track has 0 sounds.');
    return { warnings, stats: { soundCount: 0, activeCount: 0, sourceTypes: [], sequenced: 0, lfos: 0, fx: 0 } };
  }

  if (activeSounds.length === 0) {
    warnings.push('All sounds in this track are muted (silent).');
  }

  const audibleSounds = activeSounds.filter((raw) => {
    const s = normalizeSound(raw);
    if ((s.volume ?? 0) <= 0.005) return false;
    const isContinuous = s._ratios.every((r) => r === null);
    if (isContinuous && (s.envSustain ?? 1) <= 0.005) return false;
    return true;
  });

  if (activeSounds.length > 0 && audibleSounds.length === 0) {
    warnings.push('Track appears inaudible (volume ≈ 0 or continuous sound with sustain = 0).');
  }

  const defaultCount = activeSounds.filter(isDefaultLikeSound).length;
  if (activeSounds.length > 0 && defaultCount === activeSounds.length) {
    warnings.push('All active sounds are identical (or nearly identical) to the unmodified default sound.');
  }

  const sourceTypes = [...new Set(activeSounds.map((s) => s.sourceType || 'tone'))];
  let sequenced = 0;
  let lfos = 0;
  let fx = 0;

  for (const raw of activeSounds) {
    const s = normalizeSound(raw);
    if (s._ratios.some((r) => typeof r === 'number' && r > 0)) sequenced++;
    if (
      (s.volLfoDepth ?? 0) > 0 ||
      (s.panLfoDepth ?? 0) > 0 ||
      (s.autoFilterOctaves ?? 0) > 0 ||
      (s.detuneLfoDepth ?? 0) > 0
    ) {
      lfos++;
    }
    if (
      (s.reverbAmount ?? 0) > 0 ||
      (s.granulatorAmount ?? 0) > 0 ||
      (s.delayAmount ?? 0) > 0 ||
      (s.chorusAmount ?? 0) > 0 ||
      (s.distortionAmount ?? 0) > 0 ||
      (s.chebyshevAmount ?? 0) > 0
    ) {
      fx++;
    }
  }

  if (activeSounds.length === 1 && sequenced === 0 && lfos === 0 && fx === 0) {
    warnings.push('Single static sound with no sequencing, LFO modulation, or effects (check if bare sketch / test).');
  }

  return {
    warnings,
    stats: {
      soundCount: sounds.length,
      activeCount: activeSounds.length,
      sourceTypes,
      sequenced,
      lfos,
      fx,
    },
  };
}

function loadCorpus(excludeAbsPaths) {
  const corpusTracks = [];
  const corpusMixes = [];

  for (const [label, dir] of [['community', COMMUNITY_DIR], ['presets', PRESETS_DIR]]) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      const abs = path.resolve(dir, file);
      if (excludeAbsPaths.has(abs)) continue;
      const rel = path.relative(REPO_ROOT, abs);
      try {
        const data = JSON.parse(fs.readFileSync(abs, 'utf8'));
        if (data?.type === 'doom-loop-mix' && data.mix && Array.isArray(data.tracks)) {
          corpusMixes.push({
            source: label,
            file: rel,
            name: data.mix.name || file,
            author: data.mix.author || '',
            hash: canonicalMixHash(data),
          });
          for (const t of data.tracks) {
            corpusTracks.push({
              source: label,
              file: rel,
              mixName: data.mix.name || file,
              name: t.name || 'Untitled',
              author: t.author || data.mix.author || '',
              hash: canonicalTrackHash(t),
              track: t,
            });
          }
        } else if (data && Array.isArray(data.sounds)) {
          corpusTracks.push({
            source: label,
            file: rel,
            mixName: null,
            name: data.name || file,
            author: data.author || '',
            hash: canonicalTrackHash(data),
            track: data,
          });
        }
      } catch {
        // Ignore malformed unrelated files in corpus
      }
    }
  }

  return { corpusTracks, corpusMixes };
}

function validateStructure(data) {
  const errors = [];
  if (!data || typeof data !== 'object') {
    return { kind: 'unknown', errors: ['Root JSON value must be an object.'], tracks: [] };
  }

  if (data.type === 'doom-loop-mix') {
    if (!data.mix || typeof data.mix !== 'object') errors.push('Missing `mix` object.');
    if (!Array.isArray(data.tracks) || data.tracks.length === 0) errors.push('Mix has no bundled `tracks`.');
    if (data.mix) {
      if (typeof data.mix.id !== 'string' || !data.mix.id.trim()) errors.push('`mix.id` is missing.');
      if (typeof data.mix.name !== 'string' || !data.mix.name.trim()) errors.push('`mix.name` is missing.');
      if (!Array.isArray(data.mix.items) || data.mix.items.length === 0) {
        errors.push('`mix.items` must be a non-empty array.');
      } else if (Array.isArray(data.tracks)) {
        const trackIds = new Set(data.tracks.map((t) => t?.id));
        for (const it of data.mix.items) {
          if (!trackIds.has(it?.trackId)) {
            errors.push(`Mix item \`${it?.id || '?'}\` references missing trackId \`${it?.trackId}\`.`);
          }
        }
      }
    }
    const tracks = Array.isArray(data.tracks) ? data.tracks : [];
    for (const t of tracks) {
      validateTrack(t, errors);
    }
    return { kind: 'mix', errors, tracks };
  }

  validateTrack(data, errors);
  return { kind: 'track', errors, tracks: [data] };
}

function validateTrack(t, errors) {
  const label = t?.name || t?.id || 'Untitled track';
  if (typeof t?.id !== 'string' || !t.id.trim()) errors.push(`Track "${label}" is missing \`id\`.`);
  if (typeof t?.name !== 'string' || !t.name.trim()) errors.push(`Track "${label}" is missing \`name\`.`);
  if (!Array.isArray(t?.sounds) || t.sounds.length === 0) {
    errors.push(`Track "${label}" has no sounds.`);
    return;
  }
  for (const s of t.sounds) {
    if (s?.sourceType && !VALID_SOURCE_TYPES.has(s.sourceType)) {
      errors.push(`Track "${label}", sound "${s?.name || s?.id}": unknown sourceType "${s.sourceType}".`);
    }
  }
}

function extractModerationStrings(kind, data) {
  const lines = [];
  if (kind === 'mix') {
    lines.push(`**Mix name:** ${data.mix?.name || '—'}`);
    lines.push(`**Author:** ${data.mix?.author || '—'}`);
    if (data.mix?.notes) lines.push(`**Mix notes:** ${data.mix.notes}`);
    for (const t of data.tracks || []) {
      const soundNames = (t.sounds || []).map((s) => s.name || '(unnamed)').join(', ');
      const groupNames = (t.soundGroups || []).map((g) => g.name).filter(Boolean);
      const meta = [
        t.author ? `by ${t.author}` : null,
        t.ai ? `AI: ${t.ai}` : null,
      ].filter(Boolean).join(', ');
      lines.push(`- **Track:** ${t.name || '(unnamed)'}${meta ? ` _(${meta})_` : ''}`);
      if (t.notes) lines.push(`  - Notes: ${t.notes}`);
      if (groupNames.length > 0) lines.push(`  - Groups: ${groupNames.join(', ')}`);
      lines.push(`  - Sounds: ${soundNames || '—'}`);
    }
  } else {
    lines.push(`**Track name:** ${data.name || '—'}`);
    lines.push(`**Author:** ${data.author || '—'}`);
    lines.push(`**AI used:** ${data.ai || 'none'}`);
    if (data.notes) lines.push(`**Notes:** ${data.notes}`);
    const groupNames = (data.soundGroups || []).map((g) => g.name).filter(Boolean);
    if (groupNames.length > 0) lines.push(`**Groups:** ${groupNames.join(', ')}`);
    const soundNames = (data.sounds || []).map((s) => s.name || '(unnamed)').join(', ');
    lines.push(`**Sounds:** ${soundNames || '—'}`);
  }
  return lines;
}

function reviewFile(filePath, corpus) {
  const abs = path.resolve(filePath);
  const rel = path.relative(REPO_ROOT, abs);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (err) {
    return {
      file: rel,
      parseError: err.message,
      hasBlockingIssues: true,
      hasWarnings: true,
    };
  }

  const { kind, errors, tracks } = validateStructure(data);
  const warnings = [];
  const exactDuplicates = [];
  const highSimilarity = [];
  const topMatchesPerTrack = [];
  const complexityReports = [];

  if (kind === 'mix') {
    const mixHash = canonicalMixHash(data);
    for (const cm of corpus.corpusMixes) {
      if (cm.hash === mixHash) {
        exactDuplicates.push(`Exact mix duplicate of **${cm.name}** (\`${cm.file}\`, by ${cm.author || 'unknown'})`);
      }
    }
  }

  for (const t of tracks) {
    const tName = t.name || 'Untitled';
    const tHash = canonicalTrackHash(t);

    // Exact track duplicate check
    const exactMatch = corpus.corpusTracks.find((ct) => ct.hash === tHash);
    if (exactMatch) {
      const where = exactMatch.mixName
        ? `**${exactMatch.name}** in _${exactMatch.mixName}_ (\`${exactMatch.file}\`)`
        : `**${exactMatch.name}** (\`${exactMatch.file}\`)`;
      exactDuplicates.push(`Track **${tName}** is an exact duplicate of ${where} (by ${exactMatch.author || 'unknown'})`);
    }

    // Similarity scoring against corpus tracks
    const scored = corpus.corpusTracks
      .map((ct) => ({
        ...ct,
        score: trackSimilarity(t, ct.track),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3);

    topMatchesPerTrack.push({ trackName: tName, matches: scored });

    if (scored[0] && scored[0].score >= 0.80 && !exactMatch) {
      const best = scored[0];
      const pct = Math.round(best.score * 100);
      const where = best.mixName
        ? `**${best.name}** in _${best.mixName}_ (\`${best.file}\`)`
        : `**${best.name}** (\`${best.file}\`)`;
      highSimilarity.push(`Track **${tName}** is **${pct}% similar** to ${where} (by ${best.author || 'unknown'}) — verify attribution & originality`);
    }

    // Complexity & audio sanity
    const comp = analyzeTrackComplexity(t);
    complexityReports.push({ trackName: tName, ...comp });
    for (const w of comp.warnings) {
      warnings.push(kind === 'mix' ? `Track **${tName}**: ${w}` : w);
    }
  }

  const moderationStrings = extractModerationStrings(kind, data);

  return {
    file: rel,
    kind,
    name: kind === 'mix' ? data.mix?.name : data.name,
    author: kind === 'mix' ? data.mix?.author : data.author,
    lengthMinutes: kind === 'mix' ? data.mix?.lengthMinutes : null,
    errors,
    exactDuplicates,
    highSimilarity,
    warnings,
    topMatchesPerTrack,
    complexityReports,
    moderationStrings,
    hasBlockingIssues: errors.length > 0 || exactDuplicates.length > 0,
    hasWarnings: errors.length > 0 || exactDuplicates.length > 0 || highSimilarity.length > 0 || warnings.length > 0,
  };
}

function formatMarkdownReport(results) {
  const out = [];
  out.push('<!-- doom-loop-submission-review -->');
  out.push('## Community Submission Review');
  out.push('');

  for (const r of results) {
    out.push(`### \`${r.file}\``);
    out.push('');

    if (r.parseError) {
      out.push(`> [!CAUTION]`);
      out.push(`> Invalid JSON: \`${r.parseError}\``);
      out.push('');
      continue;
    }

    // Status banner
    if (r.errors.length > 0 || r.exactDuplicates.length > 0) {
      out.push('**Status:** Needs attention (schema errors or exact duplicate found)');
    } else if (r.highSimilarity.length > 0 || r.warnings.length > 0) {
      out.push('**Status:** Review flags raised — check items below');
    } else {
      out.push('**Status:** Automated checks passed — ready for listening review');
    }
    out.push('');

    // Errors
    if (r.errors.length > 0) {
      out.push('#### Schema errors');
      for (const e of r.errors) out.push(`- ${e}`);
      out.push('');
    }

    // Exact duplicates
    if (r.exactDuplicates.length > 0) {
      out.push('#### Exact duplicates');
      for (const d of r.exactDuplicates) out.push(`- ${d}`);
      out.push('');
    }

    // High similarity
    if (r.highSimilarity.length > 0) {
      out.push('#### High similarity (>= 80%)');
      for (const s of r.highSimilarity) out.push(`- ${s}`);
      out.push('');
    }

    // Audio / complexity warnings
    if (r.warnings.length > 0) {
      out.push('#### Audio & complexity flags');
      for (const w of r.warnings) out.push(`- ${w}`);
      out.push('');
    }

    // Quick complexity snapshot
    out.push('#### Track summary');
    out.push('');
    out.push('| Track | Sounds (active) | Sources | Sequenced | LFOs | FX | Closest existing match |');
    out.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (let i = 0; i < r.complexityReports.length; i++) {
      const c = r.complexityReports[i];
      const top = r.topMatchesPerTrack[i]?.matches?.[0];
      const closestStr = top
        ? `${Math.round(top.score * 100)}% — ${top.name} (\`${path.basename(top.file)}\`)`
        : '—';
      out.push(
        `| ${c.trackName} | ${c.stats.soundCount} (${c.stats.activeCount}) | ${c.stats.sourceTypes.join(', ') || '—'} | ${c.stats.sequenced} | ${c.stats.lfos} | ${c.stats.fx} | ${closestStr} |`
      );
    }
    out.push('');

    // Moderation text scan
    out.push('<details>');
    out.push('<summary>Text & naming scan (click to expand)</summary>');
    out.push('');
    for (const line of r.moderationStrings) out.push(line);
    out.push('');
    out.push('</details>');
    out.push('');
  }

  out.push('---');
  out.push('_Checklist for maintainer: listen for 30–60s, check naming, verify remix attribution if similarity is high, then merge or close._');

  return out.join('\n');
}

// CLI entry point
const args = process.argv.slice(2);
const markdownMode = args.includes('--markdown');
const fileArgs = args.filter((a) => !a.startsWith('--'));

if (fileArgs.length === 0) {
  console.error('Usage: node scripts/review-community-submission.mjs [--markdown] <file1.json> [file2.json ...]');
  process.exit(1);
}

const excludeSet = new Set(fileArgs.map((f) => path.resolve(f)));
const corpus = loadCorpus(excludeSet);
const results = fileArgs.map((f) => reviewFile(f, corpus));

if (markdownMode) {
  console.log(formatMarkdownReport(results));
} else {
  console.log(formatMarkdownReport(results));
}

// Exit with code 1 only on hard JSON/schema parse errors so PR workflow still posts comments cleanly
const hasParseOrSchemaError = results.some((r) => r.parseError || (r.errors && r.errors.length > 0));
if (hasParseOrSchemaError && !markdownMode) {
  process.exit(1);
}
