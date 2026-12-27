import type { SoundType, NoiseColor, OscillatorType } from './audio/AudioEngine';

export type LFOScale = 'second' | 'minute' | 'hour';
export type LFOType = 'sine' | 'random';

export const MIN_OCTAVE = 1;
export const MAX_OCTAVE = 6;

export interface StepConfig {
    activeNotes: string[];
    octave: number;
}

const NOTE_OCTAVE_REGEX = /^([A-G][#b]?)(-?\d+)$/;

/** Parses a note string like "C#4" or legacy "C#" into pitchClass + octave. */
export function parseStepNote(note: string, fallbackOctave = 3): { pitchClass: string; octave: number } {
    const match = NOTE_OCTAVE_REGEX.exec(note);
    if (match) {
        return { pitchClass: match[1], octave: parseInt(match[2], 10) };
    }
    return { pitchClass: note, octave: fallbackOctave };
}

/**
 * Returns octave-qualified notes (e.g. ["C3", "Eb3", "G4"]) for a StepConfig.
 * Legacy pitch-class-only notes (e.g. ["C", "Eb"]) inherit config.octave.
 */
export function normalizeStepNotes(config: StepConfig | undefined): string[] {
    if (!config || !Array.isArray(config.activeNotes)) return [];
    const fallbackOctave = config.octave ?? 3;
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of config.activeNotes) {
        const { pitchClass, octave } = parseStepNote(raw, fallbackOctave);
        const qualified = `${pitchClass}${octave}`;
        if (!seen.has(qualified)) {
            seen.add(qualified);
            result.push(qualified);
        }
    }
    return result;
}

/** Returns true if all notes in the step can shift by deltaOctaves without leaving [MIN_OCTAVE, MAX_OCTAVE]. */
export function canTransposeStep(config: StepConfig | undefined, deltaOctaves: number): boolean {
    const notes = normalizeStepNotes(config);
    if (notes.length === 0) return false;
    return notes.every(n => {
        const nextOctave = parseStepNote(n, config?.octave ?? 3).octave + deltaOctaves;
        return nextOctave >= MIN_OCTAVE && nextOctave <= MAX_OCTAVE;
    });
}

/** Transposes all notes in the step by deltaOctaves, or returns null if any note would cross the octave bounds. */
export function transposeStepNotes(config: StepConfig | undefined, deltaOctaves: number): string[] | null {
    if (!canTransposeStep(config, deltaOctaves)) return null;
    const notes = normalizeStepNotes(config);
    return notes.map(n => {
        const { pitchClass, octave } = parseStepNote(n, config?.octave ?? 3);
        return `${pitchClass}${octave + deltaOctaves}`;
    });
}

export type PlayMode = 'chord' | 'random' | 'arp';
export type ArpPattern = 'up-down' | 'down-up' | 'up' | 'down';
export type ArpTiming = 'even' | 'accelerate' | 'decelerate';
export type GongMode = 'tap' | 'brush';

const PITCH_CLASS_SEMITONES: Record<string, number> = {
    C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11
};

const NOTE_MIDI_REGEX = /^([A-G])([#b]*)(-?\d+)$/;

function noteToMidi(note: string): number {
    const match = NOTE_MIDI_REGEX.exec(note);
    if (!match) return 60;
    let semitone = PITCH_CLASS_SEMITONES[match[1]] ?? 0;
    for (const acc of match[2]) {
        if (acc === '#') semitone += 1;
        else if (acc === 'b') semitone -= 1;
    }
    const octave = parseInt(match[3], 10);
    return (octave + 1) * 12 + semitone;
}

/**
 * Orders a step's notes according to the selected arpeggiator pattern.
 * Uses exclusive turnaround on up-down / down-up so looped patterns don't double peak/trough notes.
 */
export function getArpNotes(notes: string[], pattern: ArpPattern = 'up-down'): string[] {
    if (notes.length <= 1) return [...notes];
    const sorted = [...notes].sort((a, b) => noteToMidi(a) - noteToMidi(b));
    switch (pattern) {
        case 'up':
            return sorted;
        case 'down':
            return [...sorted].reverse();
        case 'down-up': {
            const desc = [...sorted].reverse();
            return desc.length <= 2 ? desc : [...desc, ...desc.slice(1, -1).reverse()];
        }
        case 'up-down':
        default:
            return sorted.length <= 2 ? sorted : [...sorted, ...sorted.slice(1, -1).reverse()];
    }
}

/**
 * Computes per-note start offsets and durations within a single arpeggio step.
 * - 'even': equal spacing across totalDuration
 * - 'accelerate': Fibonacci-weighted durations descending (slow -> fast)
 * - 'decelerate': Fibonacci-weighted durations ascending (fast -> slow)
 */
export function getArpTimings(
    count: number,
    totalDuration: number,
    timing: ArpTiming = 'even'
): Array<{ offset: number; duration: number }> {
    if (count <= 0) return [];
    if (count === 1 || timing === 'even') {
        const subDuration = totalDuration / count;
        return Array.from({ length: count }, (_, i) => ({
            offset: i * subDuration,
            duration: subDuration,
        }));
    }

    // Build Fibonacci weights starting at 1, 2, 3, 5, 8, 13, ... so even 2-note arps have a clear curve
    const weights: number[] = [];
    let a = 1;
    let b = 2;
    for (let i = 0; i < count; i++) {
        weights.push(a);
        const next = a + b;
        a = b;
        b = next;
    }

    if (timing === 'accelerate') {
        weights.reverse();
    }

    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    const result: Array<{ offset: number; duration: number }> = [];
    let offset = 0;
    for (let i = 0; i < count; i++) {
        const duration = (weights[i] / totalWeight) * totalDuration;
        result.push({ offset, duration });
        offset += duration;
    }
    return result;
}

export interface SoundState {
    id: string;
    name: string;
    sourceType: SoundType;
    oscillatorType?: OscillatorType;
    fmHarmonicity?: number;
    fmModulationIndex?: number;
    metalHarmonicity?: number;
    metalResonance?: number;
    pluckAttackNoise?: number;
    pluckResonance?: number;
    pluckDampening?: number;
    kickPitchDecay?: number;
    kickOctaves?: number;
    gongMode?: GongMode;
    gongBrightness?: number;
    noiseColor: NoiseColor;
    stepConfigs: StepConfig[];
    stepRatios: (number | string | null)[];
    seqLengthScale: LFOScale;
    seqLengthRate: number;
    slack?: number;
    chance?: number;
    dynamics?: number;
    playMode: PlayMode;
    arpPattern?: ArpPattern;
    arpTiming?: ArpTiming;
    isMuted?: boolean;
    skipCrossfades?: boolean;
    groupId?: string;
    // Legacy properties maintained for backwards compatibility loading
    activeNotes?: string[];
    octave?: number;
    detune?: number;
    envAttack: number;
    envDecay: number;
    envSustain: number;
    envRelease: number;
    noteLengthRatio?: number;
    volume: number;
    pan: number;
    filterMinFreq: number;
    filterMaxFreq: number;
    filterFreq: number;
    filterQ: number;
    lowCutFreq?: number;
    volLfoType?: LFOType;
    volLfoScale: LFOScale;
    volLfoRate: number; // rate is duration in UI confusingly
    volLfoDepth: number;
    volLfoPhaseOffset?: number; // 0 to 1 (0% to 100%, where 100% is 360 degrees)
    panLfoType?: LFOType;
    panLfoScale: LFOScale;
    panLfoRate: number;
    panLfoDepth: number;
    panLfoPhaseOffset?: number;
    autoFilterType?: LFOType;
    autoFilterRate: number;
    autoFilterScale: LFOScale;
    autoFilterBaseFreq: number;
    autoFilterOctaves: number;
    autoFilterPhaseOffset?: number;
    detuneLfoType?: LFOType;
    detuneLfoScale?: LFOScale;
    detuneLfoRate?: number;
    detuneLfoDepth?: number;
    detuneLfoPhaseOffset?: number;
    reverbAmount: number;
    granulatorAmount?: number;
    delayAmount: number;
    delayTime?: number;
    delayFeedback?: number;
    chorusAmount: number;
    distortionAmount: number;
    chebyshevAmount: number;
}

export type GroupPlayMode = 'random' | 'all' | 'sequence';
export type AIUsage = 'none' | 'some' | 'mostly' | 'all';

export interface SoundGroupState {
    id: string;
    name?: string;
    isMuted?: boolean;
    playMode?: GroupPlayMode;
    switchProbability?: number;
    startDelay?: number; // 0 to 1 (percentage of track length in a mix)
    endPadding?: number; // 0 to 1 (percentage of track length remaining after group ends in a mix)
    fadeDuration?: number; // seconds (0 to 600), fade in/out duration in a mix
}

export interface TrackState {
    id: string;
    name: string;
    author?: string;
    ai?: AIUsage;
    notes?: string;
    gain?: number;
    transpose?: number;
    spatialize?: number;
    stereoWidth?: number;
    glue?: number;
    fog?: number;
    drift?: number;
    fripp?: number;
    granulatorGrainSize?: number;
    granulatorDensity?: number;
    granulatorSpray?: number;
    granulatorPitch?: number;
    granulatorShimmer?: number;
    granulatorReverse?: number;
    granulatorFeedback?: number;
    granulatorFreeze?: boolean;
    reverbDecay?: number;
    reverbPreDelay?: number;
    reverbLowCut?: number;
    reverbHighCut?: number;
    groupPlayMode?: GroupPlayMode;
    groupSwitchProbability?: number;
    sounds: SoundState[];
    soundGroups?: SoundGroupState[];
}

export const TRACK_GRANULATOR_DEFAULTS = {
    grainSize: 0.4,
    density: 0.5,
    spray: 0.4,
    pitch: 0,
    shimmer: 0,
    reverse: 0,
    feedback: 0.3,
    freeze: false
};

/** Track granulator settings in the shape expected by AudioManager.setTrackGranulator. */
export function getTrackGranulatorParams(track: Partial<TrackState> | undefined) {
    const d = TRACK_GRANULATOR_DEFAULTS;
    return {
        grainSize: track?.granulatorGrainSize ?? d.grainSize,
        density: track?.granulatorDensity ?? d.density,
        spray: track?.granulatorSpray ?? d.spray,
        pitch: track?.granulatorPitch ?? d.pitch,
        shimmer: track?.granulatorShimmer ?? d.shimmer,
        reverse: track?.granulatorReverse ?? d.reverse,
        feedback: track?.granulatorFeedback ?? d.feedback,
        freeze: track?.granulatorFreeze ?? d.freeze
    };
}

export type TrackItem =
    | { type: 'sound'; sound: SoundState }
    | { type: 'group'; group: SoundGroupState; sounds: SoundState[] };

export function getTrackItems(sounds: SoundState[], soundGroups: SoundGroupState[] = []): TrackItem[] {
    const groupMap = new Map<string, SoundGroupState>();
    soundGroups.forEach(g => groupMap.set(g.id, g));

    const items: TrackItem[] = [];
    const groupItemsMap = new Map<string, { type: 'group'; group: SoundGroupState; sounds: SoundState[] }>();

    for (const sound of sounds) {
        if (!sound.groupId) {
            items.push({ type: 'sound', sound });
        } else {
            let groupItem = groupItemsMap.get(sound.groupId);
            if (!groupItem) {
                const group = groupMap.get(sound.groupId) || { id: sound.groupId, name: 'Group', isMuted: false };
                groupItem = { type: 'group', group, sounds: [] };
                groupItemsMap.set(sound.groupId, groupItem);
                items.push(groupItem);
            }
            groupItem.sounds.push(sound);
        }
    }

    return items;
}

export function flattenTrackItems(items: TrackItem[]): { sounds: SoundState[]; soundGroups: SoundGroupState[] } {
    const sounds: SoundState[] = [];
    const soundGroups: SoundGroupState[] = [];

    for (const item of items) {
        if (item.type === 'sound') {
            sounds.push({ ...item.sound, groupId: undefined });
        } else if (item.type === 'group' && item.sounds.length > 0) {
            soundGroups.push(item.group);
            for (const s of item.sounds) {
                sounds.push({ ...s, groupId: item.group.id });
            }
        }
    }

    return { sounds, soundGroups };
}

export type MixLengthVariance = 'random' | 'ratios';

export interface MixItem {
    id: string; // unique ID for this instance in the mix
    trackId: string;
    weight?: number; // Spread ratio fraction
}

export interface MixState {
    id: string;
    name: string;
    items: MixItem[];
    lengthMinutes: number;
    shuffle: boolean;
    repeat: boolean;
    fadeInMinutes: number;
    fadeOutMinutes: number;
    crossFadeMinutes: number;
    lengthVariance?: MixLengthVariance;
    spread?: number;
    stopAfter?: number;
    author?: string;
    notes?: string;
}

export const DEFAULT_MIX: Omit<MixState, 'id' | 'name' | 'items'> = {
    lengthMinutes: 5,
    shuffle: false,
    repeat: false,
    fadeInMinutes: 0,
    fadeOutMinutes: 0,
    crossFadeMinutes: 0,
    lengthVariance: 'random',
    spread: 0
};

/**
 * Maximum crossfade duration (in minutes) that guarantees at most 2 tracks
 * ever overlap simultaneously, accounting for track count and item weights.
 * Capped at the UI maximum of 10 minutes (600s) and snapped down to 5s steps.
 */
export function getMaxCrossFadeMinutes(mix: Pick<MixState, 'items' | 'lengthMinutes'>): number {
    const N = mix.items.length;
    if (N <= 1) return 0;

    const weights = mix.items.map(item => item.weight || 1);
    const totalWeight = weights.reduce((a, b) => a + b, 0);
    if (totalWeight <= 0) return 0;

    const minFraction = Math.min(...weights) / totalWeight;
    const minFactor = N === 2 ? 1 : 2;
    const denom = minFactor - minFraction * (N - 1);
    if (denom <= 0) return 10;

    const rawMaxMinutes = (minFraction * mix.lengthMinutes) / denom;
    const snappedSeconds = Math.floor(Math.min(600, Math.max(0, rawMaxMinutes * 60)) / 5) * 5;
    return snappedSeconds / 60;
}

/**
 * Updates one mix item's fractional share of total mix length and proportionally
 * adjusts all other items so weights remain positive and sum to 1.
 */
export function rebalanceMixWeights(items: MixItem[], targetItemId: string, targetFraction: number): MixItem[] {
    const n = items.length;
    if (n === 0) return items;
    if (n === 1) return [{ ...items[0], weight: 1 }];

    const minFraction = Math.min(0.01, 1 / (n * 2));
    const maxFraction = 1 - (n - 1) * minFraction;
    const clampedTarget = Math.min(maxFraction, Math.max(minFraction, targetFraction));

    const totalWeight = items.reduce((sum, it) => sum + (it.weight || 1), 0);
    const currentFractions = items.map(it => (it.weight || 1) / totalWeight);

    const targetIndex = items.findIndex(it => it.id === targetItemId);
    if (targetIndex === -1) return items;

    const nextFractions = new Array<number>(n).fill(0);
    nextFractions[targetIndex] = clampedTarget;

    let remainingBudget = 1 - clampedTarget;
    const freeIndices = new Set<number>();
    for (let i = 0; i < n; i++) {
        if (i !== targetIndex) freeIndices.add(i);
    }

    while (freeIndices.size > 0) {
        let freeSum = 0;
        for (const i of freeIndices) freeSum += currentFractions[i];

        let clampedAny = false;
        for (const i of Array.from(freeIndices)) {
            const share = freeSum > 0
                ? remainingBudget * (currentFractions[i] / freeSum)
                : remainingBudget / freeIndices.size;
            if (share < minFraction) {
                nextFractions[i] = minFraction;
                remainingBudget -= minFraction;
                freeIndices.delete(i);
                clampedAny = true;
            }
        }

        if (!clampedAny) {
            for (const i of freeIndices) {
                nextFractions[i] = freeSum > 0
                    ? remainingBudget * (currentFractions[i] / freeSum)
                    : remainingBudget / freeIndices.size;
            }
            break;
        }
    }

    return items.map((it, i) => ({
        ...it,
        weight: nextFractions[i]
    }));
}


export const DEFAULT_SOUND: Omit<SoundState, 'id' | 'name'> = {
    sourceType: 'tone',
    noiseColor: 'brown',
    playMode: 'chord',
    arpPattern: 'up-down',
    arpTiming: 'even',
    isMuted: false,
    stepConfigs: [
        { activeNotes: ['G4', 'C4', 'E4'], octave: 4 },
        { activeNotes: ['G4', 'C4', 'E4'], octave: 4 },
        { activeNotes: ['G4', 'C4', 'E4'], octave: 4 },
        { activeNotes: ['G4', 'C4', 'E4'], octave: 4 },
        { activeNotes: ['G4', 'C4', 'E4'], octave: 4 },
        { activeNotes: ['G4', 'C4', 'E4'], octave: 4 },
        { activeNotes: ['G4', 'C4', 'E4'], octave: 4 },
        { activeNotes: ['G4', 'C4', 'E4'], octave: 4 },
    ],
    stepRatios: [null, null, null, null, null, null, null, null],
    seqLengthScale: 'minute',
    seqLengthRate: 30,
    slack: 0,
    chance: 1,
    dynamics: 0,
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
    envAttack: 0.5,
    envDecay: 0.1,
    envSustain: 1.0,
    envRelease: 2.0,
    noteLengthRatio: 1.0,
    volume: 0.25,
    pan: 0,
    filterMinFreq: 20,
    filterMaxFreq: 20000,
    filterFreq: 20000,
    filterQ: 1,
    lowCutFreq: 20,
    volLfoType: 'sine',
    volLfoScale: 'minute',
    volLfoRate: 30,
    volLfoDepth: 0,
    volLfoPhaseOffset: 0,
    panLfoType: 'sine',
    panLfoScale: 'minute',
    panLfoRate: 30,
    panLfoDepth: 0,
    panLfoPhaseOffset: 0,
    autoFilterType: 'sine',
    autoFilterRate: 30,
    autoFilterScale: 'minute',
    autoFilterBaseFreq: 20000,
    autoFilterOctaves: 0,
    autoFilterPhaseOffset: 0,
    detuneLfoType: 'sine',
    detuneLfoScale: 'minute',
    detuneLfoRate: 30,
    detuneLfoDepth: 0,
    detuneLfoPhaseOffset: 0,
    reverbAmount: 0,
    granulatorAmount: 0,
    delayAmount: 0,
    delayTime: 0.25,
    delayFeedback: 0.5,
    chorusAmount: 0,
    distortionAmount: 0,
    chebyshevAmount: 0
};

/**
 * Migrates legacy sound data to the current SoundState schema.
 * Handles three generations of legacy formats:
 * 1. Pre-sequencer: no stepConfigs at all
 * 2. Pre-envelope: no ADSR fields
 * 3. Pre-LFO types: missing LFO type/detune LFO fields
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function migrateSound(sound: any): SoundState {
    const base = { ...DEFAULT_SOUND };

    // If no stepConfigs, it's a very old format or a minimal AI generation
    if (!sound.stepConfigs) {
        const defaultNotes = sound.activeNotes || ['C', 'Eb', 'G', 'Bb'];
        const defaultOctave = sound.octave ?? 3;
        const defaultDetune = sound.detune ?? 0;

        return {
            ...base,
            ...sound,
            id: sound.id || `s-${Date.now()}-${Math.random().toString(36).substring(7)}`,
            name: sound.name || "Untitled Sound",
            stepConfigs: Array.from({ length: 8 }, () => ({
                activeNotes: normalizeStepNotes({ activeNotes: defaultNotes, octave: defaultOctave }),
                octave: defaultOctave,
                detune: defaultDetune
            })),
            stepRatios: [1, null, null, null, null, null, null, null]
        };
    }

    // Modern format migration: ensure step notes are octave-qualified
    const normalizedStepConfigs = Array.isArray(sound.stepConfigs)
        ? sound.stepConfigs.map((cfg: StepConfig) => ({
            ...cfg,
            activeNotes: normalizeStepNotes(cfg)
        }))
        : base.stepConfigs;

    return {
        ...base,
        ...sound,
        stepConfigs: normalizedStepConfigs
    };
}
