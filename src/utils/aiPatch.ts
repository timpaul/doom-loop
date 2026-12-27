import type {
  ArpPattern,
  ArpTiming,
  GongMode,
  GroupPlayMode,
  LFOScale,
  LFOType,
  MixItem,
  MixState,
  PlayMode,
  SoundGroupState,
  SoundState,
  StepConfig,
  TrackState,
} from '../types';
import {
  DEFAULT_MIX,
  DEFAULT_SOUND,
  MAX_OCTAVE,
  MIN_OCTAVE,
  migrateSound,
  parseStepNote,
} from '../types';
import type { NoiseColor, OscillatorType, SoundType } from '../audio/AudioEngine';

const VALID_SOUND_TYPES = new Set<SoundType>([
  'noise', 'tone', 'fm', 'metal', 'pluck', 'kick', 'gong',
]);

const VALID_OSCILLATOR_TYPES = new Set<OscillatorType>([
  'sine', 'square', 'triangle', 'sawtooth',
  'fatsine', 'fatsquare', 'fattriangle', 'fatsawtooth',
  'pulse', 'pwm',
]);

const VALID_NOISE_COLORS = new Set<NoiseColor>([
  'white', 'pink', 'brown', 'blue', 'purple', 'green',
]);

const VALID_PLAY_MODES = new Set<PlayMode>(['chord', 'random', 'arp']);
const VALID_ARP_PATTERNS = new Set<ArpPattern>(['up-down', 'down-up', 'up', 'down']);
const VALID_ARP_TIMINGS = new Set<ArpTiming>(['even', 'accelerate', 'decelerate']);
const VALID_GONG_MODES = new Set<GongMode>(['tap', 'brush']);
const VALID_LFO_TYPES = new Set<LFOType>(['sine', 'random']);
const VALID_LFO_SCALES = new Set<LFOScale>(['second', 'minute', 'hour']);
const VALID_GROUP_PLAY_MODES = new Set<GroupPlayMode>(['random', 'all', 'sequence']);

const ENHARMONIC_MAP: Record<string, string> = {
  Db: 'C#',
  'D#': 'Eb',
  Gb: 'F#',
  Ab: 'G#',
  'A#': 'Bb',
  Cb: 'B',
  Fb: 'E',
  'E#': 'F',
  'B#': 'C',
};

const VALID_PITCH_CLASSES = new Set([
  'C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'B',
]);

export interface ParsedPatchTrack {
  kind: 'track';
  track: TrackState;
  fixes: string[];
  warnings: string[];
}

export interface ParsedPatchMix {
  kind: 'mix';
  mix: MixState;
  tracks: TrackState[];
  fixes: string[];
  warnings: string[];
}

export type ParsedPatchResult = ParsedPatchTrack | ParsedPatchMix;

export type ParsePatchOutcome =
  | { ok: true; result: ParsedPatchResult }
  | { ok: false; error: string };

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

function asFiniteNumber(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/**
 * Strips // line comments and /* block comments *\/ outside JSON strings,
 * and removes trailing commas before } or ].
 */
function cleanJsonText(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i++;
      continue;
    }

    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < input.length && input[i] !== '\n') i++;
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    out += ch;
    i++;
  }

  // Remove trailing commas before closing ] or }
  return out.replace(/,(\s*[}\]])/g, '$1').trim();
}

/**
 * Extracts the most likely JSON object substring from an LLM response
 * that may contain markdown code fences or surrounding prose.
 */
function extractJsonCandidates(raw: string): string[] {
  const trimmed = raw.trim();
  const candidates: string[] = [];

  // 1. Markdown fenced code blocks (prefer json-tagged blocks first)
  const fenceRegex = /```(?:jsonc?|javascript|js)?\s*\n?([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    if (match[1]?.trim()) {
      candidates.push(match[1].trim());
    }
  }

  // 2. Raw trimmed input
  candidates.push(trimmed);

  // 3. Outermost { ... } slice in case there's prose before/after
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  return candidates;
}

function tryParseJsonObject(raw: string): { data: Record<string, unknown>; cleaned: boolean } | null {
  const candidates = extractJsonCandidates(raw);

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { data: parsed as Record<string, unknown>, cleaned: candidate !== raw.trim() };
      }
    } catch {
      // Try again after stripping comments and trailing commas
      try {
        const cleaned = cleanJsonText(candidate);
        const parsed = JSON.parse(cleaned);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return { data: parsed as Record<string, unknown>, cleaned: true };
        }
      } catch {
        // Continue to next candidate
      }
    }
  }

  return null;
}

interface SanitizeCounters {
  enharmonicNotesFixed: number;
  octavesClamped: number;
  invalidNotesDropped: number;
  stepArraysResized: number;
  invalidEnumsFixed: number;
  clampedParams: number;
  hotVolumeSounds: string[];
  bandpassSounds: string[];
  zeroSustainDrones: string[];
}

function createCounters(): SanitizeCounters {
  return {
    enharmonicNotesFixed: 0,
    octavesClamped: 0,
    invalidNotesDropped: 0,
    stepArraysResized: 0,
    invalidEnumsFixed: 0,
    clampedParams: 0,
    hotVolumeSounds: [],
    bandpassSounds: [],
    zeroSustainDrones: [],
  };
}

function normalizeNoteString(
  rawNote: unknown,
  fallbackOctave: number,
  counters: SanitizeCounters
): string | null {
  if (typeof rawNote !== 'string') return null;
  const trimmed = rawNote.trim();
  if (!trimmed) return null;

  // Capitalize first letter (e.g. "c#3" -> "C#3")
  const normalizedCase = trimmed[0].toUpperCase() + trimmed.slice(1);
  const { pitchClass, octave } = parseStepNote(normalizedCase, fallbackOctave);

  let canonicalPitch = pitchClass;
  if (ENHARMONIC_MAP[pitchClass]) {
    canonicalPitch = ENHARMONIC_MAP[pitchClass];
    counters.enharmonicNotesFixed++;
  }

  if (!VALID_PITCH_CLASSES.has(canonicalPitch)) {
    counters.invalidNotesDropped++;
    return null;
  }

  let safeOctave = Math.round(Number.isFinite(octave) ? octave : fallbackOctave);
  if (safeOctave < MIN_OCTAVE || safeOctave > MAX_OCTAVE) {
    safeOctave = clamp(safeOctave, MIN_OCTAVE, MAX_OCTAVE);
    counters.octavesClamped++;
  }

  return `${canonicalPitch}${safeOctave}`;
}

function sanitizeSound(
  raw: Record<string, unknown>,
  index: number,
  counters: SanitizeCounters
): SoundState {
  const migrated = migrateSound(raw);
  const sound: SoundState = { ...migrated };

  sound.id = typeof sound.id === 'string' && sound.id.trim()
    ? sound.id.trim()
    : `s-${Date.now()}-${index}`;
  sound.name = typeof sound.name === 'string' && sound.name.trim()
    ? sound.name.trim()
    : `Sound ${index + 1}`;

  if (!VALID_SOUND_TYPES.has(sound.sourceType)) {
    sound.sourceType = 'tone';
    counters.invalidEnumsFixed++;
  }
  if (sound.oscillatorType && !VALID_OSCILLATOR_TYPES.has(sound.oscillatorType)) {
    sound.oscillatorType = 'sine';
    counters.invalidEnumsFixed++;
  }
  if (!VALID_NOISE_COLORS.has(sound.noiseColor)) {
    sound.noiseColor = 'brown';
    counters.invalidEnumsFixed++;
  }
  if (!VALID_PLAY_MODES.has(sound.playMode)) {
    sound.playMode = 'chord';
    counters.invalidEnumsFixed++;
  }
  if (sound.arpPattern && !VALID_ARP_PATTERNS.has(sound.arpPattern)) {
    sound.arpPattern = 'up-down';
    counters.invalidEnumsFixed++;
  }
  if (sound.arpTiming && !VALID_ARP_TIMINGS.has(sound.arpTiming)) {
    sound.arpTiming = 'even';
    counters.invalidEnumsFixed++;
  }
  if (sound.gongMode && !VALID_GONG_MODES.has(sound.gongMode)) {
    sound.gongMode = 'tap';
    counters.invalidEnumsFixed++;
  }

  // LFO enums
  if (sound.volLfoType && !VALID_LFO_TYPES.has(sound.volLfoType)) {
    sound.volLfoType = 'sine';
    counters.invalidEnumsFixed++;
  }
  if (sound.panLfoType && !VALID_LFO_TYPES.has(sound.panLfoType)) {
    sound.panLfoType = 'sine';
    counters.invalidEnumsFixed++;
  }
  if (sound.autoFilterType && !VALID_LFO_TYPES.has(sound.autoFilterType)) {
    sound.autoFilterType = 'sine';
    counters.invalidEnumsFixed++;
  }
  if (sound.detuneLfoType && !VALID_LFO_TYPES.has(sound.detuneLfoType)) {
    sound.detuneLfoType = 'sine';
    counters.invalidEnumsFixed++;
  }
  if (!VALID_LFO_SCALES.has(sound.seqLengthScale)) sound.seqLengthScale = 'minute';
  if (!VALID_LFO_SCALES.has(sound.volLfoScale)) sound.volLfoScale = 'minute';
  if (!VALID_LFO_SCALES.has(sound.panLfoScale)) sound.panLfoScale = 'minute';
  if (!VALID_LFO_SCALES.has(sound.autoFilterScale)) sound.autoFilterScale = 'minute';
  if (sound.detuneLfoScale && !VALID_LFO_SCALES.has(sound.detuneLfoScale)) {
    sound.detuneLfoScale = 'minute';
  }

  // Step configs: enforce exactly 8 steps and valid octave-qualified notes
  const rawSteps = Array.isArray(raw.stepConfigs) ? raw.stepConfigs : sound.stepConfigs;
  if (!Array.isArray(rawSteps) || rawSteps.length !== 8) {
    counters.stepArraysResized++;
  }
  const fixedStepConfigs: StepConfig[] = [];
  for (let i = 0; i < 8; i++) {
    const src = Array.isArray(rawSteps) && rawSteps[i] && typeof rawSteps[i] === 'object'
      ? (rawSteps[i] as Partial<StepConfig>)
      : DEFAULT_SOUND.stepConfigs[i];
    const rawOctave = asFiniteNumber(src.octave) ?? 3;
    const safeOctave = clamp(Math.round(rawOctave), MIN_OCTAVE, MAX_OCTAVE);
    if (safeOctave !== Math.round(rawOctave)) {
      counters.octavesClamped++;
    }
    const seen = new Set<string>();
    const activeNotes: string[] = [];
    if (Array.isArray(src.activeNotes)) {
      for (const n of src.activeNotes) {
        const normalized = normalizeNoteString(n, safeOctave, counters);
        if (normalized && !seen.has(normalized)) {
          seen.add(normalized);
          activeNotes.push(normalized);
        }
      }
    }
    fixedStepConfigs.push({ activeNotes, octave: safeOctave });
  }
  sound.stepConfigs = fixedStepConfigs;

  // Step ratios: enforce exactly 8 entries (positive int | "-" | null)
  const rawRatios = Array.isArray(raw.stepRatios) ? raw.stepRatios : sound.stepRatios;
  if (!Array.isArray(rawRatios) || rawRatios.length !== 8) {
    counters.stepArraysResized++;
  }
  const fixedRatios: (number | string | null)[] = [];
  for (let i = 0; i < 8; i++) {
    const r = Array.isArray(rawRatios) ? rawRatios[i] : null;
    if (r === null || r === undefined || r === '') {
      fixedRatios.push(null);
    } else if (r === '-' || r === 'rest' || r === 0) {
      fixedRatios.push('-');
    } else {
      const num = asFiniteNumber(r);
      if (num !== undefined && num > 0) {
        fixedRatios.push(Math.max(1, Math.round(num)));
      } else {
        fixedRatios.push(null);
      }
    }
  }
  sound.stepRatios = fixedRatios;

  // Clamp numeric ranges
  const clampField = <K extends keyof SoundState>(
    key: K,
    min: number,
    max: number,
    fallback: number
  ) => {
    const num = asFiniteNumber(sound[key]);
    if (num === undefined) {
      (sound as unknown as Record<string, unknown>)[key] = fallback;
      return;
    }
    const clamped = clamp(num, min, max);
    if (clamped !== num) counters.clampedParams++;
    (sound as unknown as Record<string, unknown>)[key] = clamped;
  };

  clampField('volume', 0, 1, 0.25);
  clampField('pan', -1, 1, 0);
  clampField('envAttack', 0.005, 10, 0.5);
  clampField('envDecay', 0.005, 10, 0.1);
  clampField('envSustain', 0, 1, 1);
  clampField('envRelease', 0.01, 10, 2);
  clampField('noteLengthRatio', 0.05, 1, 1);
  clampField('filterFreq', 20, 20000, 20000);
  clampField('filterQ', 0.1, 20, 1);
  clampField('lowCutFreq', 20, 5000, 20);
  clampField('autoFilterBaseFreq', 20, 20000, 20000);
  clampField('autoFilterOctaves', 0, 10, 0);
  clampField('seqLengthRate', 0.1, 86400, 30);
  clampField('volLfoDepth', 0, 1, 0);
  clampField('panLfoDepth', 0, 1, 0);
  clampField('detuneLfoDepth', 0, 1, 0);
  clampField('reverbAmount', 0, 1, 0);
  clampField('granulatorAmount', 0, 1, 0);
  clampField('delayAmount', 0, 1, 0);
  clampField('chorusAmount', 0, 1, 0);
  clampField('distortionAmount', 0, 1, 0);
  clampField('chebyshevAmount', 0, 1, 0);

  // Audio-engine advisories (non-blocking)
  if (!sound.isMuted && sound.volume > 0.35) {
    counters.hotVolumeSounds.push(sound.name);
  }
  const isContinuous = fixedRatios.every(r => r === null);
  if (isContinuous && sound.sourceType !== 'noise' && sound.envSustain === 0) {
    counters.zeroSustainDrones.push(sound.name);
  }

  return sound;
}

function sanitizeTrack(
  raw: Record<string, unknown>,
  index: number,
  counters: SanitizeCounters
): TrackState {
  const rawSounds = Array.isArray(raw.sounds) ? raw.sounds : [];
  const sounds = rawSounds
    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
    .map((s, sIdx) => sanitizeSound(s, sIdx, counters));

  // Ensure unique sound IDs within the track
  const usedSoundIds = new Set<string>();
  for (let i = 0; i < sounds.length; i++) {
    if (usedSoundIds.has(sounds[i].id)) {
      sounds[i].id = `${sounds[i].id}-${i + 1}`;
    }
    usedSoundIds.add(sounds[i].id);
  }

  const rawGroups = Array.isArray(raw.soundGroups) ? raw.soundGroups : [];
  const soundGroups: SoundGroupState[] = rawGroups
    .filter((g): g is Record<string, unknown> => Boolean(g && typeof g === 'object' && typeof g.id === 'string'))
    .map((g, gIdx) => {
      const playMode = VALID_GROUP_PLAY_MODES.has(g.playMode as GroupPlayMode)
        ? (g.playMode as GroupPlayMode)
        : 'all';
      return {
        id: String(g.id),
        name: typeof g.name === 'string' && g.name.trim() ? g.name.trim() : `Group ${gIdx + 1}`,
        isMuted: Boolean(g.isMuted),
        playMode,
        switchProbability: asFiniteNumber(g.switchProbability) !== undefined
          ? clamp(asFiniteNumber(g.switchProbability)!, 0, 1)
          : undefined,
        startDelay: asFiniteNumber(g.startDelay) !== undefined
          ? clamp(asFiniteNumber(g.startDelay)!, 0, 1)
          : undefined,
        endPadding: asFiniteNumber(g.endPadding) !== undefined
          ? clamp(asFiniteNumber(g.endPadding)!, 0, 1)
          : undefined,
        fadeDuration: asFiniteNumber(g.fadeDuration) !== undefined
          ? clamp(asFiniteNumber(g.fadeDuration)!, 0, 600)
          : undefined,
      };
    });

  const legacyStereoWidth = asFiniteNumber(raw.stereoWidth);
  const rawSpatialize = asFiniteNumber(raw.spatialize) ?? legacyStereoWidth ?? 1;

  return {
    id: typeof raw.id === 'string' && raw.id.trim()
      ? raw.id.trim()
      : `track-${Date.now()}-${index}`,
    name: typeof raw.name === 'string' && raw.name.trim()
      ? raw.name.trim()
      : `AI Track ${index + 1}`,
    author: typeof raw.author === 'string' ? raw.author : undefined,
    ai: raw.ai === 'none' || raw.ai === 'some' || raw.ai === 'mostly' || raw.ai === 'all'
      ? raw.ai
      : undefined,
    notes: typeof raw.notes === 'string' ? raw.notes : undefined,
    gain: clamp(asFiniteNumber(raw.gain) ?? 0, -24, 12),
    transpose: clamp(Math.round(asFiniteNumber(raw.transpose) ?? 0), -24, 24),
    spatialize: clamp(rawSpatialize, 0, 2),
    glue: clamp(asFiniteNumber(raw.glue) ?? 0, 0, 1),
    drift: clamp(asFiniteNumber(raw.drift) ?? 0, 0, 1),
    fog: clamp(asFiniteNumber(raw.fog) ?? 0, 0, 1),
    fripp: clamp(asFiniteNumber(raw.fripp) ?? 0, 0, 1),
    granulatorGrainSize: asFiniteNumber(raw.granulatorGrainSize) !== undefined
      ? clamp(asFiniteNumber(raw.granulatorGrainSize)!, 0.05, 2)
      : undefined,
    granulatorDensity: asFiniteNumber(raw.granulatorDensity) !== undefined
      ? clamp(asFiniteNumber(raw.granulatorDensity)!, 0, 1)
      : undefined,
    granulatorSpray: asFiniteNumber(raw.granulatorSpray) !== undefined
      ? clamp(asFiniteNumber(raw.granulatorSpray)!, 0, 1)
      : undefined,
    granulatorPitch: asFiniteNumber(raw.granulatorPitch) !== undefined
      ? clamp(asFiniteNumber(raw.granulatorPitch)!, -24, 24)
      : undefined,
    granulatorShimmer: asFiniteNumber(raw.granulatorShimmer) !== undefined
      ? clamp(asFiniteNumber(raw.granulatorShimmer)!, 0, 1)
      : undefined,
    granulatorReverse: asFiniteNumber(raw.granulatorReverse) !== undefined
      ? clamp(asFiniteNumber(raw.granulatorReverse)!, 0, 1)
      : undefined,
    granulatorFeedback: asFiniteNumber(raw.granulatorFeedback) !== undefined
      ? clamp(asFiniteNumber(raw.granulatorFeedback)!, 0, 0.9)
      : undefined,
    granulatorFreeze: typeof raw.granulatorFreeze === 'boolean' ? raw.granulatorFreeze : undefined,
    reverbDecay: clamp(asFiniteNumber(raw.reverbDecay) ?? 4, 0.1, 30),
    reverbPreDelay: clamp(asFiniteNumber(raw.reverbPreDelay) ?? 0.01, 0, 0.2),
    reverbLowCut: clamp(asFiniteNumber(raw.reverbLowCut) ?? 20, 20, 5000),
    reverbHighCut: clamp(asFiniteNumber(raw.reverbHighCut) ?? 20000, 200, 20000),
    groupPlayMode: VALID_GROUP_PLAY_MODES.has(raw.groupPlayMode as GroupPlayMode)
      ? (raw.groupPlayMode as GroupPlayMode)
      : 'all',
    groupSwitchProbability: clamp(asFiniteNumber(raw.groupSwitchProbability) ?? 0, 0, 1),
    sounds,
    soundGroups,
  };
}

function summarizeCounters(counters: SanitizeCounters, cleanedJson: boolean): { fixes: string[]; warnings: string[] } {
  const fixes: string[] = [];
  const warnings: string[] = [];

  if (cleanedJson) fixes.push('Extracted and cleaned JSON formatting');
  if (counters.enharmonicNotesFixed > 0) {
    fixes.push(`Normalized ${counters.enharmonicNotesFixed} enharmonic note name${counters.enharmonicNotesFixed === 1 ? '' : 's'}`);
  }
  if (counters.octavesClamped > 0) {
    fixes.push(`Clamped ${counters.octavesClamped} out-of-range octave${counters.octavesClamped === 1 ? '' : 's'}`);
  }
  if (counters.invalidNotesDropped > 0) {
    fixes.push(`Removed ${counters.invalidNotesDropped} unrecognized note${counters.invalidNotesDropped === 1 ? '' : 's'}`);
  }
  if (counters.stepArraysResized > 0) {
    fixes.push(`Resized ${counters.stepArraysResized} sequencer array${counters.stepArraysResized === 1 ? '' : 's'} to 8 steps`);
  }
  if (counters.invalidEnumsFixed > 0) {
    fixes.push(`Fixed ${counters.invalidEnumsFixed} invalid synth/LFO option${counters.invalidEnumsFixed === 1 ? '' : 's'}`);
  }
  if (counters.clampedParams > 0) {
    fixes.push(`Clamped ${counters.clampedParams} out-of-range parameter${counters.clampedParams === 1 ? '' : 's'}`);
  }

  if (counters.hotVolumeSounds.length >= 2) {
    warnings.push(
      `${counters.hotVolumeSounds.length} sounds have volume above 0.35 — may push the master limiter`
    );
  }
  if (counters.zeroSustainDrones.length > 0) {
    warnings.push(
      `Continuous sound${counters.zeroSustainDrones.length === 1 ? '' : 's'} with envSustain = 0 (${counters.zeroSustainDrones.slice(0, 2).join(', ')}) will be silent`
    );
  }

  return { fixes, warnings };
}

/**
 * Forgivingly parses, validates, and auto-fixes a Doom Loop Track or Mix JSON
 * pasted from an LLM or uploaded from a file.
 */
export function parseAndFixPatchInput(rawText: string): ParsePatchOutcome {
  if (!rawText.trim()) {
    return { ok: false, error: 'Paste JSON from your LLM or drop a .json file.' };
  }

  const parsed = tryParseJsonObject(rawText);
  if (!parsed) {
    return {
      ok: false,
      error: 'Could not find valid JSON. Ask your LLM to output raw JSON without syntax errors.',
    };
  }

  const { data, cleaned } = parsed;
  const counters = createCounters();

  // Case 1: Mix payload ({ type: "doom-loop-mix", mix, tracks } or { mix, tracks })
  if (
    (data.type === 'doom-loop-mix' || data.mix) &&
    data.mix &&
    typeof data.mix === 'object' &&
    !Array.isArray(data.mix)
  ) {
    const rawMix = data.mix as Record<string, unknown>;
    const rawTracks = Array.isArray(data.tracks) ? data.tracks : [];
    const tracks = rawTracks
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
      .map((t, idx) => sanitizeTrack(t, idx, counters));

    const trackIds = new Set(tracks.map(t => t.id));
    const rawItems = Array.isArray(rawMix.items) ? rawMix.items : [];
    let items: MixItem[] = rawItems
      .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
      .map((it, idx) => ({
        id: typeof it.id === 'string' && it.id.trim() ? it.id.trim() : `item-${idx + 1}`,
        trackId: typeof it.trackId === 'string' ? it.trackId.trim() : '',
        weight: asFiniteNumber(it.weight),
      }))
      .filter(it => Boolean(it.trackId));

    const { fixes, warnings } = summarizeCounters(counters, cleaned);

    if (items.length === 0 && tracks.length > 0) {
      items = tracks.map((t, idx) => ({
        id: `item-${idx + 1}`,
        trackId: t.id,
        weight: 1 / tracks.length,
      }));
      fixes.push('Generated mix items from bundled tracks');
    } else if (tracks.length > 0) {
      const missingCount = items.filter(it => !trackIds.has(it.trackId)).length;
      if (missingCount > 0) {
        warnings.push(`${missingCount} mix item${missingCount === 1 ? '' : 's'} reference track IDs not included in tracks[]`);
      }
    }

    if (tracks.length === 0 && items.length === 0) {
      return { ok: false, error: 'Mix JSON has no tracks or items.' };
    }

    const mix: MixState = {
      ...DEFAULT_MIX,
      id: typeof rawMix.id === 'string' && rawMix.id.trim() ? rawMix.id.trim() : `mix-${Date.now()}`,
      name: typeof rawMix.name === 'string' && rawMix.name.trim() ? rawMix.name.trim() : 'AI Mix',
      author: typeof rawMix.author === 'string' ? rawMix.author : undefined,
      notes: typeof rawMix.notes === 'string' ? rawMix.notes : undefined,
      items,
      lengthMinutes: clamp(asFiniteNumber(rawMix.lengthMinutes) ?? DEFAULT_MIX.lengthMinutes, 0.5, 480),
      shuffle: Boolean(rawMix.shuffle),
      repeat: Boolean(rawMix.repeat),
      fadeInMinutes: clamp(asFiniteNumber(rawMix.fadeInMinutes) ?? 0, 0, 10),
      fadeOutMinutes: clamp(asFiniteNumber(rawMix.fadeOutMinutes) ?? 0, 0, 10),
      crossFadeMinutes: clamp(asFiniteNumber(rawMix.crossFadeMinutes) ?? 0, 0, 10),
      lengthVariance: rawMix.lengthVariance === 'ratios' || rawMix.lengthVariance === 'random'
        ? rawMix.lengthVariance
        : DEFAULT_MIX.lengthVariance,
      spread: clamp(asFiniteNumber(rawMix.spread) ?? 0, 0, 1),
      stopAfter: asFiniteNumber(rawMix.stopAfter),
    };

    return {
      ok: true,
      result: { kind: 'mix', mix, tracks, fixes, warnings },
    };
  }

  // Case 2: Track payload ({ sounds: [...] })
  if (Array.isArray(data.sounds)) {
    const track = sanitizeTrack(data, 0, counters);
    const { fixes, warnings } = summarizeCounters(counters, cleaned);
    if (track.sounds.length === 0) {
      warnings.push('Track has no sounds yet');
    }
    return {
      ok: true,
      result: { kind: 'track', track, fixes, warnings },
    };
  }

  // Case 3: Single sound object pasted directly -> wrap in a 1-sound track
  if (typeof data.sourceType === 'string' || Array.isArray(data.stepConfigs)) {
    const sound = sanitizeSound(data, 0, counters);
    const { fixes, warnings } = summarizeCounters(counters, cleaned);
    fixes.push('Wrapped single sound object into a track');
    const track: TrackState = {
      id: `track-${Date.now()}`,
      name: sound.name || 'AI Track',
      sounds: [sound],
      soundGroups: [],
    };
    return {
      ok: true,
      result: { kind: 'track', track, fixes, warnings },
    };
  }

  return {
    ok: false,
    error: 'JSON does not look like a Doom Loop track (needs "sounds": [...]) or mix (needs "mix" and "tracks").',
  };
}

const SCHEMA_RULES = `Follow these exact Doom Loop schema and audio-engine rules so the patch imports cleanly and sounds balanced:

- Valid JSON only (no comments, no trailing commas). Output ONLY the JSON (or a single \`\`\`json code block).
- SoundState rules:
  - sourceType: "tone" | "fm" | "metal" | "pluck" | "kick" | "gong" | "noise"
  - oscillatorType (for "tone"): "sine" | "triangle" | "sawtooth" | "square" | "fatsine" | "fattriangle" | "fatsawtooth" | "fatsquare" | "pulse" | "pwm"
  - noiseColor (for "noise"): "white" | "pink" | "brown" | "blue" | "purple" | "green"
  - gongMode (for "gong"): "tap" | "brush" (gongBrightness: 0–1)
  - Sequencer: stepConfigs and stepRatios MUST each have exactly 8 entries.
    - stepConfigs[i]: { "activeNotes": ["C3", "Eb3", "G3"], "octave": 3 }
    - Allowed pitch classes ONLY: C, C#, D, Eb, E, F, F#, G, G#, A, Bb, B (no Db, D#, Gb, Ab, A#). Octaves 1–6.
    - stepRatios[i]: positive integer (relative step length), "-" (rest), or null (skipped). All nulls = continuous drone using step 1.
    - seqLengthRate is ALWAYS in seconds (e.g. 0.75 for fast loops, 30–60 for slow pads).
    - playMode: "chord" | "random" | "arp" (arpPattern: "up-down" | "down-up" | "up" | "down", arpTiming: "even" | "accelerate" | "decelerate"). Optional: slack (0–1), chance (0–1), dynamics (0–1).
  - Envelopes: envAttack/envDecay/envRelease (0.005–10s), envSustain (0–1; must be > 0 for drones), noteLengthRatio (0.1–1.0).
  - Mix balance & engine quirks:
    - Keep individual sound volume low (0.06–0.25; lower for chords, pluck, metal, fm) so summing stays below the -0.3 dB limiter.
    - Leave filterFreq at 20000 for normal full-range sounds (values < 18000 switch the static filter to bandpass). Use lowCutFreq (20–1000) and autoFilterBaseFreq (200–6000) + autoFilterOctaves (0–3) for lowpass shaping.
    - LFO rates (volLfoRate, panLfoRate, autoFilterRate, detuneLfoRate) are cycle durations in seconds.
- Track bus fields:
  - gain (-12 to 6), transpose (0), spatialize (0–2, typically 1.1–1.6), glue (0–1), fog (0–1), drift (0–1), fripp (0–1, tape delay)
  - Reverb: reverbDecay (0.5–20s), reverbPreDelay (0.01–0.05), reverbLowCut (100–400), reverbHighCut (2500–12000)
  - Granulator: granulatorGrainSize (0.08–1.5), granulatorDensity (0–1), granulatorSpray (0–1), granulatorPitch (-12, 0, or 12), granulatorShimmer (0–1), granulatorReverse (0–1), granulatorFeedback (0–0.75), granulatorFreeze (false)
  - Optional soundGroups: [{ "id": "grp-1", "name": "...", "isMuted": false, "playMode": "random" | "sequence" | "all", "switchProbability": 0.5 }] (assign sounds via "groupId": "grp-1").`;

export interface BuildPromptOptions {
  kind: 'track' | 'mix';
  userIdea: string;
  currentTrack?: TrackState;
  currentMix?: MixState;
  bundledTracks?: TrackState[];
}

export function buildAiPrompt({
  kind,
  userIdea,
  currentTrack,
  currentMix,
  bundledTracks = [],
}: BuildPromptOptions): string {
  const idea = userIdea.trim();

  if (kind === 'track' && currentTrack) {
    const goal = idea || '[DESCRIBE WHAT YOU WANT TO CHANGE — e.g. "Make the pad darker and slower, add a sparse high metallic shimmer, and widen the stereo field."]';
    return `Modify this Doom Loop (doomloop.cc) Track JSON according to my request below.

Request: ${goal}

${SCHEMA_RULES}

Return the complete updated TrackState JSON object (keeping the same top-level shape).

Current Track JSON:
\`\`\`json
${JSON.stringify(currentTrack, null, 2)}
\`\`\``;
  }

  if (kind === 'mix' && currentMix) {
    const goal = idea || '[DESCRIBE WHAT YOU WANT TO CHANGE — e.g. "Add a brighter closing movement in G major, soften the crossfades, and make movement 2 more rhythmic."]';
    const payload = {
      type: 'doom-loop-mix',
      mix: currentMix,
      tracks: bundledTracks,
    };
    return `Modify this Doom Loop (doomloop.cc) Mix JSON according to my request below.

Request: ${goal}

${SCHEMA_RULES}
- Mix rules: keep adjacent track keys harmonically compatible for crossfades, and ensure every mix.items[].trackId matches a track in tracks[].

Return the complete updated Mix JSON object ({ "type": "doom-loop-mix", "mix": {...}, "tracks": [...] }).

Current Mix JSON:
\`\`\`json
${JSON.stringify(payload, null, 2)}
\`\`\``;
  }

  if (kind === 'mix') {
    const goal = idea || '[DESCRIBE YOUR DESIRED STYLE, MOOD, REFERENCES, AND NUMBER OF MOVEMENTS — e.g. "A 4-movement nocturnal ambient & warm analog drone suite, ~15 minutes total, moving from C minor to Eb major and back."]';
    return `Create a complete, valid JSON mix file for the Doom Loop web synthesizer app (doomloop.cc).

Style & mood: ${goal}

Top-level JSON structure:
{
  "type": "doom-loop-mix",
  "mix": {
    "id": "mix-<unique-slug>",
    "name": "<Mix Name>",
    "author": "AI",
    "notes": "<Short description>",
    "lengthMinutes": 15,
    "shuffle": false,
    "repeat": false,
    "fadeInMinutes": 0.25,
    "fadeOutMinutes": 0.5,
    "crossFadeMinutes": 0.5,
    "lengthVariance": "ratios",
    "spread": 0.05,
    "items": [
      { "id": "item-1", "trackId": "track-1", "weight": 0.25 }
    ]
  },
  "tracks": [ /* 3–5 TrackState objects (4–6 sounds each) whose IDs match mix.items[].trackId */ ]
}

${SCHEMA_RULES}
- Choose adjacent track keys that share common tones so crossfades stay harmonious.`;
  }

  // New track from scratch
  const goal = idea || '[DESCRIBE YOUR DESIRED TRACK — e.g. "A warm, slowly evolving C minor tape-loop drone with a deep sub floor, soft fifth pad, and sparse arpeggiated bell overtones."]';
  return `Create a complete, valid JSON track file for the Doom Loop web synthesizer app (doomloop.cc).

Style & mood: ${goal}

Top-level JSON structure:
{
  "id": "track-<unique-slug>",
  "name": "<Track Name>",
  "author": "AI",
  "notes": "<Short description>",
  "spatialize": 1.3,
  "glue": 0.2,
  "fog": 0.15,
  "drift": 0.2,
  "fripp": 0.15,
  "reverbDecay": 8,
  "reverbPreDelay": 0.02,
  "reverbLowCut": 180,
  "reverbHighCut": 6500,
  "sounds": [ /* 4–6 SoundState objects */ ],
  "soundGroups": []
}

${SCHEMA_RULES}`;
}
