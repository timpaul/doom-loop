import * as Tone from 'tone';
import { AudioEngine } from './AudioEngine';
import { GranulatorEffect, type GranulateParams } from './GranulatorEffect';

/** Length of the live capture buffer used by the track-level granulator. */
export const TRACK_GRANULATOR_BUFFER_SECONDS = 16;
import { getArpNotes, getArpTimings, getTrackGranulatorParams, normalizeStepNotes, type SoundState, type TrackState } from '../types';

export class TrackBus {
    public dryGain: Tone.Gain;
    public reverb: Tone.Convolver;
    public lowCutFilter: Tone.Filter;
    public highCutFilter: Tone.Filter;
    public summingGain: Tone.Gain;
    public midSideSplit: Tone.MidSideSplit;
    public midSideMerge: Tone.MidSideMerge;
    public midGain: Tone.Gain;
    public sideGain: Tone.Gain;
    public glueBypassGain: Tone.Gain;
    public glueWetGain: Tone.Gain;
    public compressor: Tone.Compressor;
    public makeupGain: Tone.Gain;
    public vibrato: Tone.Vibrato;
    public fogFilter: Tone.Filter;
    public trimGain: Tone.Gain;
    public outputGain: Tone.Gain;

    public frippSendGain: Tone.Gain;
    public frippReturnGain: Tone.Gain;
    public frippDelayL: Tone.Delay;
    public frippDelayR: Tone.Delay;
    public frippFilterL: Tone.Filter;
    public frippFilterR: Tone.Filter;
    public frippHighpassL: Tone.Filter;
    public frippHighpassR: Tone.Filter;
    public frippFeedbackL: Tone.Gain;
    public frippFeedbackR: Tone.Gain;
    public frippCrossL: Tone.Gain;
    public frippCrossR: Tone.Gain;
    public frippSplit: Tone.Split;
    public frippMerge: Tone.Merge;

    public granulator: GranulatorEffect;
    public granulatorDryGain: Tone.Gain;
    public granulatorReverbSendGain: Tone.Gain;

    public transpose: number = 0;
    public spatialize: number = 1.0;
    public glue: number = 0;
    public drift: number = 0;
    public fog: number = 0;
    public fripp: number = 0;
    public gainDb: number = 0;

    private currentDecay: number;
    private currentPreDelay: number;
    private regenerateTimer: ReturnType<typeof setTimeout> | null = null;
    private frippResetTimer: ReturnType<typeof setTimeout> | null = null;
    private isDisposed = false;

    constructor(
        destination: Tone.ToneAudioNode,
        initialDecay = 4,
        initialPreDelay = 0.01,
        initialLowCut = 20,
        initialHighCut = 20000,
        initialSpatialize = 1.0,
        initialTranspose = 0,
        initialGlue = 0,
        initialDrift = 0,
        initialFog = 0,
        initialFripp = 0,
        initialVolume = 1,
        initialGainDb = 0
    ) {
        this.outputGain = new Tone.Gain(initialVolume);
        this.outputGain.connect(destination);

        this.gainDb = initialGainDb;
        this.trimGain = new Tone.Gain(Tone.dbToGain(initialGainDb));
        this.trimGain.connect(this.outputGain);

        this.transpose = initialTranspose;
        this.spatialize = initialSpatialize;
        this.glue = initialGlue;
        this.drift = initialDrift;
        this.fog = initialFog;
        this.fripp = initialFripp;

        this.midSideSplit = new Tone.MidSideSplit();
        this.midSideMerge = new Tone.MidSideMerge();
        this.midGain = new Tone.Gain(1.0);
        this.sideGain = new Tone.Gain(Math.max(0, initialSpatialize));

        this.midSideSplit.mid.connect(this.midGain);
        this.midSideSplit.side.connect(this.sideGain);
        this.midGain.connect(this.midSideMerge.mid);
        this.sideGain.connect(this.midSideMerge.side);

        this.compressor = new Tone.Compressor({
            threshold: -24,
            ratio: 2,
            attack: 0.03,
            release: 0.35,
            knee: 30
        });
        this.makeupGain = new Tone.Gain(1.0);
        this.glueBypassGain = new Tone.Gain(initialGlue === 0 ? 1 : Math.cos(initialGlue * Math.PI / 2));
        this.glueWetGain = new Tone.Gain(initialGlue === 0 ? 0 : Math.sin(initialGlue * Math.PI / 2));

        this.vibrato = new Tone.Vibrato({
            frequency: 0.35,
            depth: 0,
            maxDelay: 0.008,
            type: 'sine'
        });
        this.vibrato.wet.value = initialDrift === 0 ? 0 : 1.0;

        this.fogFilter = new Tone.Filter({
            type: 'lowpass',
            frequency: 20000,
            rolloff: -12,
            Q: 0.5
        });
        this.vibrato.connect(this.fogFilter);
        this.fogFilter.connect(this.trimGain);

        // Dry bypass path -> Vibrato
        this.midSideMerge.connect(this.glueBypassGain);
        this.glueBypassGain.connect(this.vibrato);

        // Wet compressed path -> Vibrato
        this.midSideMerge.connect(this.compressor);
        this.compressor.connect(this.makeupGain);
        this.makeupGain.connect(this.glueWetGain);
        this.glueWetGain.connect(this.vibrato);

        if (initialGlue > 0) {
            this.applyGlue(initialGlue, 0);
        }
        if (initialDrift > 0) {
            this.applyDrift(initialDrift, 0);
        }
        if (initialFog > 0) {
            this.applyFog(initialFog, 0);
        }

        this.summingGain = new Tone.Gain(1);
        this.summingGain.connect(this.midSideSplit);

        // Shared 100%-wet track granulator send-return bus (mirrors Tone.Reverb).
        // Each AudioEngine sends into `this.granulator`; its wet grain cloud splits
        // between `summingGain` and `reverb` according to the sending sounds' reverb levels.
        this.granulator = new GranulatorEffect({ bufferSeconds: TRACK_GRANULATOR_BUFFER_SECONDS });
        this.granulatorDryGain = new Tone.Gain(1);
        this.granulatorReverbSendGain = new Tone.Gain(0);
        this.granulator.connect(this.granulatorDryGain);
        this.granulatorDryGain.connect(this.summingGain);

        // Frippertronics dual sound-on-sound tape loop
        this.frippSendGain = new Tone.Gain(0);
        this.frippReturnGain = new Tone.Gain(0);

        this.frippSplit = new Tone.Split();
        this.frippMerge = new Tone.Merge();

        // 3.2s on Left, 3.8s on Right for polymetric tape delay
        this.frippDelayL = new Tone.Delay({ delayTime: 3.2, maxDelay: 4 });
        this.frippDelayR = new Tone.Delay({ delayTime: 3.8, maxDelay: 4 });

        // Tape head lowpass (4.5 kHz) + gentle highpass (140 Hz) so each repeat warms without low-mid buildup
        this.frippFilterL = new Tone.Filter({ type: 'lowpass', frequency: 4500, rolloff: -12, Q: 0.5 });
        this.frippFilterR = new Tone.Filter({ type: 'lowpass', frequency: 4500, rolloff: -12, Q: 0.5 });
        this.frippHighpassL = new Tone.Filter({ type: 'highpass', frequency: 140, rolloff: -12, Q: 0.5 });
        this.frippHighpassR = new Tone.Filter({ type: 'highpass', frequency: 140, rolloff: -12, Q: 0.5 });

        // Direct feedback and cross-channel bleed
        this.frippFeedbackL = new Tone.Gain(0.72);
        this.frippFeedbackR = new Tone.Gain(0.72);
        this.frippCrossL = new Tone.Gain(0.08);
        this.frippCrossR = new Tone.Gain(0.08);

        // Send: summingGain -> frippSendGain -> frippSplit
        this.summingGain.connect(this.frippSendGain);
        this.frippSendGain.connect(this.frippSplit);

        // Left tape loop
        this.frippSplit.connect(this.frippDelayL, 0);
        this.frippDelayL.connect(this.frippFilterL);
        this.frippFilterL.connect(this.frippHighpassL);
        this.frippHighpassL.connect(this.frippFeedbackL);
        this.frippFeedbackL.connect(this.frippDelayL);
        this.frippHighpassL.connect(this.frippCrossL);
        this.frippCrossL.connect(this.frippDelayR);
        this.frippHighpassL.connect(this.frippMerge, 0, 0);

        // Right tape loop
        this.frippSplit.connect(this.frippDelayR, 1);
        this.frippDelayR.connect(this.frippFilterR);
        this.frippFilterR.connect(this.frippHighpassR);
        this.frippHighpassR.connect(this.frippFeedbackR);
        this.frippFeedbackR.connect(this.frippDelayR);
        this.frippHighpassR.connect(this.frippCrossR);
        this.frippCrossR.connect(this.frippDelayL);
        this.frippHighpassR.connect(this.frippMerge, 0, 1);

        // Return: frippMerge -> frippReturnGain -> midSideSplit
        this.frippMerge.connect(this.frippReturnGain);
        this.frippReturnGain.connect(this.midSideSplit);

        if (initialFripp > 0) {
            this.applyFripp(initialFripp, 0);
        }

        this.dryGain = new Tone.Gain(1);
        this.dryGain.connect(this.summingGain);

        this.currentDecay = initialDecay;
        this.currentPreDelay = initialPreDelay;
        const initialIr = AudioEngine.getOrGenerateReverbBuffer(initialDecay, initialPreDelay);
        this.reverb = new Tone.Convolver(initialIr ?? undefined);

        this.lowCutFilter = new Tone.Filter({ type: 'highpass', frequency: initialLowCut });
        this.highCutFilter = new Tone.Filter({ type: 'lowpass', frequency: initialHighCut });

        this.reverb.chain(this.lowCutFilter, this.highCutFilter, this.summingGain);
        this.granulator.connect(this.granulatorReverbSendGain);
        this.granulatorReverbSendGain.connect(this.reverb);
    }

    public setSpatialize(factor: number) {
        this.spatialize = factor;
        this.sideGain.gain.rampTo(Math.max(0, factor), 0.05);
    }

    public setGlue(glue: number) {
        this.glue = Math.max(0, Math.min(1, glue));
        this.applyGlue(this.glue, 0.05);
    }

    private applyGlue(g: number, rampTime = 0.05) {
        const dry = Math.cos(g * Math.PI / 2);
        const wet = Math.sin(g * Math.PI / 2);

        const ratio = 1.5 + g * 2.5;
        const threshold = -12 - g * 24;
        const makeup = 1 + g * 0.7;

        this.compressor.threshold.value = threshold;
        this.compressor.ratio.value = ratio;

        if (rampTime > 0) {
            this.glueBypassGain.gain.rampTo(dry, rampTime);
            this.glueWetGain.gain.rampTo(wet, rampTime);
            this.makeupGain.gain.rampTo(makeup, rampTime);
        } else {
            this.glueBypassGain.gain.value = dry;
            this.glueWetGain.gain.value = wet;
            this.makeupGain.gain.value = makeup;
        }
    }

    public setDrift(drift: number) {
        this.drift = Math.max(0, Math.min(1, drift));
        this.applyDrift(this.drift, 0.05);
    }

    private applyDrift(d: number, rampTime = 0.05) {
        if (d === 0) {
            if (rampTime > 0) {
                this.vibrato.wet.rampTo(0, rampTime);
                this.vibrato.depth.rampTo(0, rampTime);
            } else {
                this.vibrato.wet.value = 0;
                this.vibrato.depth.value = 0;
            }
        } else {
            const targetDepth = d * 0.7;
            if (rampTime > 0) {
                this.vibrato.wet.rampTo(1.0, rampTime);
                this.vibrato.depth.rampTo(targetDepth, rampTime);
            } else {
                this.vibrato.wet.value = 1.0;
                this.vibrato.depth.value = targetDepth;
            }
        }
    }

    public setFog(fog: number) {
        this.fog = Math.max(0, Math.min(1, fog));
        this.applyFog(this.fog, 0.05);
    }

    private applyFog(f: number, rampTime = 0.05) {
        // At f = 0: 20000 Hz (fully open, clear daylight)
        // At f = 1: 300 Hz (deep submerged ambient fog)
        // Smooth exponential cutoff mapping
        const freq = Math.max(300, Math.min(20000, 20000 * Math.pow(300 / 20000, f)));
        if (rampTime > 0) {
            this.fogFilter.frequency.rampTo(freq, rampTime);
        } else {
            this.fogFilter.frequency.value = freq;
        }
    }

    public setFripp(fripp: number) {
        this.fripp = Math.max(0, Math.min(1, fripp));
        if (this.frippResetTimer) {
            clearTimeout(this.frippResetTimer);
            this.frippResetTimer = null;
            this.clearFripp();
            this.granulator.clear();
        }
        this.applyFripp(this.fripp, 0.05);
    }

    private applyFripp(f: number, rampTime = 0.05) {
        const level = Math.sin(f * Math.PI / 2) * 0.85;
        const mainFeedback = 0.65 + f * 0.14;
        const crossFeedback = 0.05 + f * 0.04;

        if (rampTime > 0) {
            this.frippSendGain.gain.rampTo(level, rampTime);
            this.frippReturnGain.gain.rampTo(level, rampTime);
            this.frippFeedbackL.gain.rampTo(mainFeedback, rampTime);
            this.frippFeedbackR.gain.rampTo(mainFeedback, rampTime);
            this.frippCrossL.gain.rampTo(crossFeedback, rampTime);
            this.frippCrossR.gain.rampTo(crossFeedback, rampTime);
        } else {
            this.frippSendGain.gain.value = level;
            this.frippReturnGain.gain.value = level;
            this.frippFeedbackL.gain.value = mainFeedback;
            this.frippFeedbackR.gain.value = mainFeedback;
            this.frippCrossL.gain.value = crossFeedback;
            this.frippCrossR.gain.value = crossFeedback;
        }
    }

    public stop() {
        if (this.isDisposed) return;
        const now = Tone.now();
        this.frippReturnGain.gain.cancelScheduledValues(now);
        this.frippReturnGain.gain.rampTo(0, 0.05);
        this.frippSendGain.gain.cancelScheduledValues(now);
        this.frippSendGain.gain.rampTo(0, 0.05);
        this.frippFeedbackL.gain.cancelScheduledValues(now);
        this.frippFeedbackL.gain.rampTo(0, 0.05);
        this.frippFeedbackR.gain.cancelScheduledValues(now);
        this.frippFeedbackR.gain.rampTo(0, 0.05);
        this.frippCrossL.gain.cancelScheduledValues(now);
        this.frippCrossL.gain.rampTo(0, 0.05);
        this.frippCrossR.gain.cancelScheduledValues(now);
        this.frippCrossR.gain.rampTo(0, 0.05);

        // Fade out lingering grains and wipe the capture buffer so the next play starts fresh.
        // The next setGranulator() call (on play) restores the wet level.
        this.granulator.silenceWet(0.05);

        if (this.frippResetTimer) {
            clearTimeout(this.frippResetTimer);
        }
        this.frippResetTimer = setTimeout(() => {
            this.frippResetTimer = null;
            if (!this.isDisposed) {
                this.clearFripp();
                this.granulator.clear();
            }
        }, 60);
    }

    private clearFripp() {
        if (this.isDisposed) return;
        try {
            this.frippSplit.disconnect();
            this.frippFeedbackL.disconnect();
            this.frippCrossR.disconnect();
            this.frippFeedbackR.disconnect();
            this.frippCrossL.disconnect();

            this.frippDelayL.disconnect();
            this.frippDelayR.disconnect();
            this.frippDelayL.dispose();
            this.frippDelayR.dispose();
        } catch {
            // Ignore disconnection errors if nodes are already torn down
        }

        this.frippDelayL = new Tone.Delay({ delayTime: 3.2, maxDelay: 4 });
        this.frippDelayR = new Tone.Delay({ delayTime: 3.8, maxDelay: 4 });

        // Left tape loop
        this.frippSplit.connect(this.frippDelayL, 0);
        this.frippDelayL.connect(this.frippFilterL);
        this.frippFeedbackL.connect(this.frippDelayL);
        this.frippCrossR.connect(this.frippDelayL);

        // Right tape loop
        this.frippSplit.connect(this.frippDelayR, 1);
        this.frippDelayR.connect(this.frippFilterR);
        this.frippFeedbackR.connect(this.frippDelayR);
        this.frippCrossL.connect(this.frippDelayR);
    }

    public activateGranulator() {
        if (this.isDisposed) return;
        this.granulator.activate();
    }

    public setGranulatorReverbBalance(reverbRatio: number) {
        if (this.isDisposed) return;
        const r = Math.max(0, Math.min(1, reverbRatio));
        const angle = r * (Math.PI / 2);
        const dryVal = r >= 0.999 ? 0 : Math.cos(angle);
        const wetVal = r <= 0.001 ? 0 : Math.sin(angle);
        this.granulatorDryGain.gain.rampTo(dryVal, 0.1);
        this.granulatorReverbSendGain.gain.rampTo(wetVal, 0.1);
    }

    public setGranulator(params: GranulateParams) {
        if (this.isDisposed) return;
        if (this.frippResetTimer) {
            clearTimeout(this.frippResetTimer);
            this.frippResetTimer = null;
            this.clearFripp();
            this.granulator.clear();
        }
        this.granulator.setParams(params);
    }

    public setReverbParams(decay: number, preDelay: number) {
        const decayChanged = Math.abs(this.currentDecay - decay) >= 0.01;
        const preDelayChanged = Math.abs(this.currentPreDelay - preDelay) >= 0.001;
        if (!decayChanged && !preDelayChanged) return;

        this.currentDecay = decay;
        this.currentPreDelay = preDelay;

        if (this.regenerateTimer) {
            clearTimeout(this.regenerateTimer);
        }
        this.regenerateTimer = setTimeout(() => {
            if (!this.isDisposed) {
                const buf = AudioEngine.getOrGenerateReverbBuffer(decay, preDelay);
                if (buf) {
                    this.reverb.buffer = new Tone.ToneAudioBuffer(buf);
                }
            }
        }, 150);
    }

    public setDecay(decay: number) {
        this.setReverbParams(decay, this.currentPreDelay);
    }

    public setFilters(lowCut: number, highCut: number) {
        this.lowCutFilter.frequency.rampTo(Math.max(20, lowCut), 0.05);
        this.highCutFilter.frequency.rampTo(Math.min(20000, highCut), 0.05);
    }

    public setVolume(volume: number, rampTime = 0.02) {
        this.outputGain.gain.rampTo(volume, rampTime);
    }

    public setGain(gainDb: number, rampTime = 0.05) {
        const clamped = Math.max(-24, Math.min(12, gainDb));
        this.gainDb = clamped;
        const linear = Tone.dbToGain(clamped);
        if (rampTime > 0) {
            this.trimGain.gain.rampTo(linear, rampTime);
        } else {
            this.trimGain.gain.value = linear;
        }
    }

    public dispose() {
        this.isDisposed = true;
        if (this.regenerateTimer) {
            clearTimeout(this.regenerateTimer);
            this.regenerateTimer = null;
        }
        if (this.frippResetTimer) {
            clearTimeout(this.frippResetTimer);
            this.frippResetTimer = null;
        }
        this.reverb.dispose();
        this.lowCutFilter.dispose();
        this.highCutFilter.dispose();
        this.summingGain.dispose();
        this.granulator.dispose();
        this.granulatorDryGain.dispose();
        this.granulatorReverbSendGain.dispose();
        this.midSideSplit.dispose();
        this.midSideMerge.dispose();
        this.midGain.dispose();
        this.sideGain.dispose();
        this.glueBypassGain.dispose();
        this.glueWetGain.dispose();
        this.compressor.dispose();
        this.makeupGain.dispose();
        this.vibrato.dispose();
        this.fogFilter.dispose();
        this.frippSendGain.dispose();
        this.frippReturnGain.dispose();
        this.frippSplit.dispose();
        this.frippMerge.dispose();
        this.frippDelayL.dispose();
        this.frippDelayR.dispose();
        this.frippFilterL.dispose();
        this.frippFilterR.dispose();
        this.frippHighpassL.dispose();
        this.frippHighpassR.dispose();
        this.frippFeedbackL.dispose();
        this.frippFeedbackR.dispose();
        this.frippCrossL.dispose();
        this.frippCrossR.dispose();
        this.dryGain.dispose();
        this.trimGain.dispose();
        this.outputGain.dispose();
    }
}

const MASTER_GAIN_DB = 6;

const FOREGROUND_LOOKAHEAD = 0.1;
const FOREGROUND_UPDATE_INTERVAL = 0.05;
const BACKGROUND_LOOKAHEAD = 4.0;
const BACKGROUND_UPDATE_INTERVAL = 0.5;

function createSilentWavUrl(durationSeconds = 10): string {
    const sampleRate = 8000;
    const numSamples = sampleRate * durationSeconds;
    const buffer = new ArrayBuffer(44 + numSamples);
    const view = new DataView(buffer);
    const writeStr = (offset: number, str: string) => {
        for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + numSamples, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true); // PCM fmt chunk size
    view.setUint16(20, 1, true); // PCM format
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate, true); // byteRate
    view.setUint16(32, 1, true); // blockAlign
    view.setUint16(34, 8, true); // 8-bit
    writeStr(36, 'data');
    view.setUint32(40, numSamples, true);
    new Uint8Array(buffer, 44).fill(0x80); // unsigned 8-bit PCM silence
    return URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' }));
}

type AudioSessionType = 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient' | 'play-and-record';

interface NavigatorWithAudioSession extends Navigator {
    audioSession?: {
        type: AudioSessionType;
        state?: string;
    };
}

class AudioManager {
    private static instance: AudioManager;

    public masterChannel: Tone.Volume;
    private masterLimiter: Tone.Limiter;
    private masterOutputTap: Tone.Gain;
    private engines: Map<string, AudioEngine> = new Map();
    private soundStates: Map<string, SoundState> = new Map();
    private engineMixItemIds: Map<string, string | undefined> = new Map();
    private previousSources: Map<string, string> = new Map();
    private trackBuses: Map<string, TrackBus> = new Map();
    private mainTrackBus: TrackBus | null = null;
    private pendingDisposalEngines: Map<string, { engine: AudioEngine; timer: ReturnType<typeof setTimeout> }> = new Map();
    private soundPlayingSteps: Map<string, { step: number | null; notes: string[] }> = new Map();
    private stepListeners: Map<string, Set<(step: number | null, notes: string[]) => void>> = new Map();
    private groupGainRamps: Map<string, { startGain: number; targetGain: number; startTime: number; endTime: number; version: number }> = new Map();
    private engineGroupRampVersions: Map<string, number> = new Map();
    private groupRampCounter = 0;
    private activePreviewNotes: Map<string, Set<string>> = new Map();

    private isInitialized = false;
    private isPlaybackActive = false;
    private lifecycleBound = false;
    private contextStateListenerBound: AudioContext | null = null;
    private lookAheadDrainTimer: ReturnType<typeof setInterval> | null = null;
    private autoResumeTimer: ReturnType<typeof setTimeout> | null = null;
    private frozenCheckTimer: ReturnType<typeof setTimeout> | null = null;
    private isResettingContext = false;
    private lastContextResetAt = 0;
    private highWaterNow = 0;
    private currentMasterVolume = 1;
    private mediaAnchor: HTMLAudioElement | null = null;
    private anchorPriming = false;
    private anchorPrimeTimer: ReturnType<typeof setTimeout> | null = null;
    private remotePauseHandler: (() => void) | null = null;
    private remotePlayHandler: (() => void) | null = null;

    private constructor() {
        // Use 'playback' latencyHint so the browser audio thread gets a larger hardware
        // buffer (typically 20-85ms instead of ~3ms), preventing underrun crackles during
        // heavy mix crossfades without affecting ambient playback.
        if (typeof window !== 'undefined') {
            try {
                const playbackCtx = new Tone.Context({
                    latencyHint: 'playback',
                    lookAhead: FOREGROUND_LOOKAHEAD,
                    updateInterval: FOREGROUND_UPDATE_INTERVAL
                });
                Tone.setContext(playbackCtx);
            } catch {
                // Fall back to default Tone context if unavailable
            }
        }
        this.masterChannel = new Tone.Volume(MASTER_GAIN_DB);
        this.masterLimiter = new Tone.Limiter(-0.3);
        this.masterOutputTap = new Tone.Gain(1);
    }

    public getMasterTap(): Tone.Gain {
        return this.masterOutputTap;
    }

    public static getInstance(): AudioManager {
        if (!AudioManager.instance) {
            AudioManager.instance = new AudioManager();
        }
        return AudioManager.instance;
    }

    public setRemoteControlHandlers(handlers: { onPlay?: () => void; onPause?: () => void } | null) {
        this.remotePlayHandler = handlers?.onPlay ?? null;
        this.remotePauseHandler = handlers?.onPause ?? null;
    }

    public getPlaybackActive(): boolean {
        return this.isPlaybackActive;
    }

    private ensureMediaAnchor(): HTMLAudioElement | null {
        if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
        if (!this.mediaAnchor) {
            try {
                const url = createSilentWavUrl(10);
                const audio = new Audio(url);
                audio.loop = true;
                audio.preload = 'auto';
                audio.setAttribute('playsinline', '');
                audio.setAttribute('webkit-playsinline', '');
                // Keep unmuted with silent PCM samples so iOS WebKit registers this
                // element with the lock-screen Now Playing / MediaSession pipeline.
                audio.volume = 0.01;
                audio.addEventListener('pause', () => {
                    // Programmatic pauses always set isPlaybackActive = false first.
                    // If playback is still active, this pause came from the OS / lock screen.
                    if (this.isPlaybackActive) {
                        this.remotePauseHandler?.();
                    }
                });
                audio.addEventListener('play', () => {
                    // Only treat as an external OS / lock-screen play if not already active or priming.
                    if (!this.isPlaybackActive && !this.anchorPriming) {
                        this.remotePlayHandler?.();
                    }
                });
                this.mediaAnchor = audio;
            } catch {
                return null;
            }
        }
        return this.mediaAnchor;
    }

    private clearAnchorPrimeTimer() {
        if (this.anchorPrimeTimer !== null) {
            clearTimeout(this.anchorPrimeTimer);
            this.anchorPrimeTimer = null;
        }
    }

    /**
     * Synchronously starts the silent <audio> anchor inside a user gesture so iOS Safari
     * unlocks it for MediaSession / lock-screen controls. If full playback doesn't activate
     * shortly after (e.g. a piano key preview), automatically pauses it again.
     */
    private primeMediaAnchor() {
        if (this.isPlaybackActive) return;
        const anchor = this.ensureMediaAnchor();
        if (!anchor) return;
        this.clearAnchorPrimeTimer();
        this.anchorPriming = true;
        try {
            void anchor.play().catch(() => {
                // Ignore if browser blocks playback
            });
        } catch {
            // Ignore
        }
        this.anchorPrimeTimer = setTimeout(() => {
            this.anchorPrimeTimer = null;
            this.anchorPriming = false;
            if (!this.isPlaybackActive && this.mediaAnchor && !this.mediaAnchor.paused) {
                try {
                    this.mediaAnchor.pause();
                } catch {
                    // Ignore
                }
            }
        }, 500);
    }

    private startMediaAnchor() {
        this.clearAnchorPrimeTimer();
        this.anchorPriming = false;
        const anchor = this.ensureMediaAnchor();
        if (!anchor) return;
        if (anchor.paused) {
            try {
                void anchor.play().catch(() => {
                    // Ignore if browser blocks playback
                });
            } catch {
                // Ignore
            }
        }
    }

    private stopMediaAnchor() {
        this.clearAnchorPrimeTimer();
        this.anchorPriming = false;
        if (this.mediaAnchor && !this.mediaAnchor.paused) {
            try {
                this.mediaAnchor.pause();
            } catch {
                // Ignore
            }
        }
    }

    private setAudioSessionType(type: AudioSessionType) {
        const nav = navigator as NavigatorWithAudioSession;
        if (nav.audioSession) {
            try {
                if (nav.audioSession.type !== type) {
                    nav.audioSession.type = type;
                }
            } catch {
                // Ignore if unsupported or restricted in current browser context
            }
        }
    }

    private bindContextStateListener() {
        try {
            const rawCtx = Tone.getContext().rawContext as AudioContext;
            if (!rawCtx || this.contextStateListenerBound === rawCtx) return;
            this.contextStateListenerBound = rawCtx;
            rawCtx.addEventListener('statechange', () => {
                if (!this.isPlaybackActive || this.isResettingContext) return;
                // Ignore stale listeners from a previously closed context
                if (Tone.getContext().rawContext !== rawCtx) return;
                const state = rawCtx.state as string;
                if (state === 'suspended' || state === 'interrupted') {
                    // If the media session anchor is paused, the OS/user intentionally paused
                    // playback (e.g. lock screen, Control Center, headphones unplugged, or another app).
                    if (this.mediaAnchor && this.mediaAnchor.paused) {
                        return;
                    }
                    this.scheduleAutoResume(300);
                }
            });
        } catch {
            // Ignore if rawContext doesn't support addEventListener
        }
    }

    private bindLifecycleListeners() {
        this.bindContextStateListener();
        if (this.lifecycleBound || typeof document === 'undefined') return;
        this.lifecycleBound = true;

        document.addEventListener('visibilitychange', () => {
            if (!this.isPlaybackActive) {
                this.setForegroundLookAheadImmediate();
                return;
            }
            if (document.visibilityState === 'hidden') {
                this.enterBackgroundScheduling();
            } else {
                this.exitBackgroundScheduling();
                this.attemptAutoResume();
                this.scheduleFrozenContextCheck();
            }
        });
    }

    private clearLookAheadDrain() {
        if (this.lookAheadDrainTimer !== null) {
            clearInterval(this.lookAheadDrainTimer);
            this.lookAheadDrainTimer = null;
        }
    }

    private clearFrozenCheck() {
        if (this.frozenCheckTimer !== null) {
            clearTimeout(this.frozenCheckTimer);
            this.frozenCheckTimer = null;
        }
    }

    /**
     * Detects the iOS WebKit "zombie AudioContext" bug where state reports "running"
     * (or refuses to leave "interrupted"/"suspended") after returning from background,
     * yet currentTime is completely frozen and no audio reaches the speakers.
     */
    private scheduleFrozenContextCheck() {
        this.clearFrozenCheck();
        if (!this.isPlaybackActive || this.isResettingContext) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

        const startClock = Tone.immediate();
        this.frozenCheckTimer = setTimeout(() => {
            this.frozenCheckTimer = null;
            if (!this.isPlaybackActive || this.isResettingContext) return;
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

            const endClock = Tone.immediate();
            const rawState = Tone.getContext().state as string;
            if (endClock <= startClock + 0.001 || rawState !== 'running') {
                void this.resetAudioContext();
            }
        }, 400);
    }

    private async resumeWithTimeout(timeoutMs = 1200): Promise<boolean> {
        const rawState = Tone.getContext().state as string;
        if (rawState === 'running') return true;
        if (rawState === 'closed') return false;

        try {
            const result = await Promise.race([
                Tone.start().then(() => (Tone.getContext().state as string) === 'running'),
                new Promise<boolean>(resolve => setTimeout(() => resolve(false), timeoutMs))
            ]);
            return result;
        } catch {
            return false;
        }
    }

    /**
     * Tears down a wedged/zombie AudioContext and builds a fresh Tone.Context in place,
     * then notifies AppContext to re-sync active playback so the user doesn't need to
     * reload the page or restart the Home Screen app.
     */
    public async resetAudioContext(): Promise<void> {
        if (this.isResettingContext) return;
        const nowMs = Date.now();
        if (nowMs - this.lastContextResetAt < 4000) return;

        this.isResettingContext = true;
        this.lastContextResetAt = nowMs;
        this.clearFrozenCheck();
        this.clearLookAheadDrain();

        try {
            this.clearAll();
            try { this.masterChannel.dispose(); } catch { /* ignore */ }
            try { this.masterLimiter.dispose(); } catch { /* ignore */ }
            try { this.masterOutputTap.dispose(); } catch { /* ignore */ }

            const oldCtx = Tone.getContext();
            try {
                if ((oldCtx.state as string) !== 'closed') {
                    await Promise.race([
                        oldCtx.dispose(),
                        new Promise(resolve => setTimeout(resolve, 300))
                    ]);
                }
            } catch { /* ignore */ }

            AudioEngine.resetSharedReverb();
            this.setAudioSessionType('playback');

            const newCtx = new Tone.Context({
                latencyHint: 'playback',
                lookAhead: FOREGROUND_LOOKAHEAD,
                updateInterval: FOREGROUND_UPDATE_INTERVAL
            });
            Tone.setContext(newCtx);

            this.masterChannel = new Tone.Volume(MASTER_GAIN_DB);
            this.masterLimiter = new Tone.Limiter(-0.3);
            this.masterOutputTap = new Tone.Gain(1);
            this.masterChannel.chain(this.masterLimiter, this.masterOutputTap, Tone.getDestination());
            this.setMasterVolume(this.currentMasterVolume);

            this.isInitialized = true;
            this.contextStateListenerBound = null;
            this.bindContextStateListener();

            await this.resumeWithTimeout(1200);
            AudioEngine.warmSharedReverb();

            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('audio-context-reset'));
            }
        } finally {
            this.isResettingContext = false;
        }
    }

    private setContextTiming(lookAhead: number, updateInterval: number) {
        const ctx = Tone.getContext() as Tone.Context;
        ctx.lookAhead = lookAhead;
        // Set updateInterval explicitly after lookAhead (Tone's lookAhead setter defaults updateInterval to lookAhead / 2)
        if ('updateInterval' in ctx) {
            ctx.updateInterval = updateInterval;
        }
    }

    private setForegroundLookAheadImmediate() {
        this.clearLookAheadDrain();
        this.setContextTiming(FOREGROUND_LOOKAHEAD, FOREGROUND_UPDATE_INTERVAL);
    }

    private enterBackgroundScheduling() {
        this.clearLookAheadDrain();
        this.setContextTiming(BACKGROUND_LOOKAHEAD, BACKGROUND_UPDATE_INTERVAL);
    }

    /**
     * Smoothly drains lookAhead back from BACKGROUND_LOOKAHEAD to FOREGROUND_LOOKAHEAD
     * without ever letting Tone.now() (currentTime + lookAhead) move backwards, which
     * would cause Tone.Clock to double-trigger already-scheduled events.
     */
    private exitBackgroundScheduling() {
        this.clearLookAheadDrain();
        if (Tone.getContext().lookAhead <= FOREGROUND_LOOKAHEAD) {
            this.setContextTiming(FOREGROUND_LOOKAHEAD, FOREGROUND_UPDATE_INTERVAL);
            return;
        }
        this.highWaterNow = Tone.immediate() + Tone.getContext().lookAhead;
        this.lookAheadDrainTimer = setInterval(() => {
            if (!this.isPlaybackActive) {
                this.setForegroundLookAheadImmediate();
                return;
            }
            const remaining = this.highWaterNow - Tone.immediate();
            if (remaining <= FOREGROUND_LOOKAHEAD) {
                this.setForegroundLookAheadImmediate();
            } else {
                this.setContextTiming(remaining, FOREGROUND_UPDATE_INTERVAL);
            }
        }, 100);
    }

    private scheduleAutoResume(delayMs: number) {
        if (this.autoResumeTimer !== null) {
            clearTimeout(this.autoResumeTimer);
        }
        this.autoResumeTimer = setTimeout(() => {
            this.autoResumeTimer = null;
            this.attemptAutoResume();
        }, delayMs);
    }

    private attemptAutoResume() {
        if (!this.isPlaybackActive || this.isResettingContext) return;
        const rawState = Tone.getContext().state as string;
        if (rawState !== 'running' && rawState !== 'closed') {
            this.setAudioSessionType('playback');
            Tone.getContext().resume().catch(() => {
                // Browser may require a user gesture to resume after some interruptions
            });
        }
    }

    public setPlaybackActive(active: boolean) {
        this.isPlaybackActive = active;
        if (active) {
            this.setAudioSessionType('playback');
            this.startMediaAnchor();
            this.bindLifecycleListeners();
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
                this.enterBackgroundScheduling();
            } else {
                this.scheduleFrozenContextCheck();
            }
        } else {
            this.stopMediaAnchor();
            this.clearFrozenCheck();
            if (this.autoResumeTimer !== null) {
                clearTimeout(this.autoResumeTimer);
                this.autoResumeTimer = null;
            }
            this.setForegroundLookAheadImmediate();
            this.setAudioSessionType('auto');
        }
    }

    public async initialize() {
        // Set playback audio session & prime silent <audio> anchor synchronously inside the user gesture for iOS
        this.setAudioSessionType('playback');
        this.primeMediaAnchor();
        // Kick off AudioContext.resume() synchronously inside the tap gesture (critical for iOS Safari iframes)
        try {
            const rawCtx = Tone.getContext().rawContext as AudioContext;
            if (rawCtx && rawCtx.state !== 'running' && rawCtx.state !== 'closed') {
                void rawCtx.resume();
            }
        } catch {
            // Ignore if rawContext is not yet available
        }
        if (this.isInitialized) {
            // Always resume inside the user gesture in case iOS suspended/interrupted the context
            const resumed = await this.resumeWithTimeout(1200);
            if (!resumed && (Tone.getContext().state as string) !== 'running') {
                await this.resetAudioContext();
            }
            return;
        }
        const started = await this.resumeWithTimeout(1500);
        if (!started && (Tone.getContext().state as string) !== 'running') {
            await this.resetAudioContext();
            return;
        }
        this.masterChannel.chain(this.masterLimiter, this.masterOutputTap, Tone.getDestination());
        this.isInitialized = true;
        this.bindLifecycleListeners();
        AudioEngine.warmSharedReverb();
    }

    public async resumeContext() {
        this.setAudioSessionType('playback');
        if ((Tone.getContext().state as string) !== 'running') {
            await this.resumeWithTimeout(1200);
        }
    }

    public async suspendContext(): Promise<void> {
        try {
            const rawCtx = Tone.getContext().rawContext as AudioContext;
            if (rawCtx && rawCtx.state === 'running') {
                await rawCtx.suspend();
            }
        } catch {
            // Ignore if suspend is unsupported
        }
    }

    public getSharedStream(): MediaStream | null {
        return null;
    }

    public getTrackBus(
        mixItemId?: string,
        decay = 4,
        preDelay = 0.01,
        lowCut = 20,
        highCut = 20000,
        spatialize = 1.0,
        transpose = 0,
        glue = 0,
        drift = 0,
        fog = 0,
        fripp = 0,
        gainDb = 0
    ): TrackBus {
        if (mixItemId) {
            let bus = this.trackBuses.get(mixItemId);
            if (!bus) {
                bus = new TrackBus(this.masterChannel, decay, preDelay, lowCut, highCut, spatialize, transpose, glue, drift, fog, fripp, 0, gainDb);
                this.trackBuses.set(mixItemId, bus);
            }
            return bus;
        }
        if (!this.mainTrackBus) {
            this.mainTrackBus = new TrackBus(this.masterChannel, decay, preDelay, lowCut, highCut, spatialize, transpose, glue, drift, fog, fripp, 1, gainDb);
        }
        return this.mainTrackBus;
    }

    public getTrackChannel(mixItemId: string): Tone.Gain {
        return this.getTrackBus(mixItemId).outputGain;
    }

    public setTrackReverb(
        config: { decay?: number; preDelay?: number; lowCut?: number; highCut?: number },
        mixItemId?: string
    ) {
        const decay = config.decay ?? 4;
        const preDelay = config.preDelay ?? 0.01;
        const lowCut = config.lowCut ?? 20;
        const highCut = config.highCut ?? 20000;

        const bus = mixItemId ? this.trackBuses.get(mixItemId) : this.mainTrackBus;
        if (bus) {
            bus.setReverbParams(decay, preDelay);
            bus.setFilters(lowCut, highCut);
        } else {
            this.getTrackBus(mixItemId, decay, preDelay, lowCut, highCut);
        }
    }

    public setTrackDecay(decay: number, mixItemId?: string) {
        this.setTrackReverb({ decay }, mixItemId);
    }

    public setTrackTranspose(transpose: number, mixItemId?: string, rampTime = 0.05) {
        const bus = mixItemId ? this.trackBuses.get(mixItemId) : this.mainTrackBus;
        if (bus) {
            bus.transpose = transpose;
        } else {
            this.getTrackBus(mixItemId).transpose = transpose;
        }

        for (const [engineId, engine] of this.engines.entries()) {
            const matchesTrack = this.engineMixItemIds.get(engineId) === mixItemId;
            if (matchesTrack) {
                const sound = this.soundStates.get(engineId);
                const soundDetune = sound?.detune ?? 0;
                engine.setDetune(soundDetune + transpose * 100, rampTime);
            }
        }
    }

    public setTrackSpatialize(spatialize: number, mixItemId?: string) {
        const bus = mixItemId ? this.trackBuses.get(mixItemId) : this.mainTrackBus;
        if (bus) {
            bus.setSpatialize(spatialize);
        } else {
            this.getTrackBus(mixItemId).setSpatialize(spatialize);
        }
    }

    public setTrackGlue(glue: number, mixItemId?: string) {
        const bus = mixItemId ? this.trackBuses.get(mixItemId) : this.mainTrackBus;
        if (bus) {
            bus.setGlue(glue);
        } else {
            this.getTrackBus(mixItemId).setGlue(glue);
        }
    }

    public setTrackDrift(drift: number, mixItemId?: string) {
        const bus = mixItemId ? this.trackBuses.get(mixItemId) : this.mainTrackBus;
        if (bus) {
            bus.setDrift(drift);
        } else {
            this.getTrackBus(mixItemId).setDrift(drift);
        }
    }

    public setTrackFog(fog: number, mixItemId?: string) {
        const bus = mixItemId ? this.trackBuses.get(mixItemId) : this.mainTrackBus;
        if (bus) {
            bus.setFog(fog);
        } else {
            this.getTrackBus(mixItemId).setFog(fog);
        }
    }

    public setTrackFripp(fripp: number, mixItemId?: string) {
        const bus = mixItemId ? this.trackBuses.get(mixItemId) : this.mainTrackBus;
        if (bus) {
            bus.setFripp(fripp);
        } else {
            this.getTrackBus(mixItemId).setFripp(fripp);
        }
    }

    public setTrackGain(gainDb: number, mixItemId?: string) {
        const bus = mixItemId ? this.trackBuses.get(mixItemId) : this.mainTrackBus;
        if (bus) {
            bus.setGain(gainDb);
        } else {
            this.getTrackBus(mixItemId).setGain(gainDb);
        }
    }

    public setTrackGranulator(params: GranulateParams, mixItemId?: string) {
        const bus = mixItemId ? this.trackBuses.get(mixItemId) : this.mainTrackBus;
        (bus ?? this.getTrackBus(mixItemId)).setGranulator(params);
    }

    public getEngine(id: string, mixItemId?: string): AudioEngine {
        const engineId = mixItemId ? `${mixItemId}-${id}` : id;

        // If there is an engine pending deferred disposal with this ID, cancel disposal and reuse it
        const pending = this.pendingDisposalEngines.get(engineId);
        if (pending) {
            clearTimeout(pending.timer);
            this.pendingDisposalEngines.delete(engineId);
            this.engines.set(engineId, pending.engine);
            this.engineMixItemIds.set(engineId, mixItemId);
            pending.engine.onStep = (step, notes) => {
                this.notifyStep(id, step, notes);
            };
            return pending.engine;
        }

        let engine = this.engines.get(engineId);
        if (!engine) {
            const bus = this.getTrackBus(mixItemId);
            engine = new AudioEngine(bus.dryGain, bus.reverb, bus.granulator);
            engine.onStep = (step, notes) => {
                this.notifyStep(id, step, notes);
            };
            this.engines.set(engineId, engine);
            this.engineMixItemIds.set(engineId, mixItemId);
            if (this.isInitialized) {
                engine.initialize();
            }
        } else {
            engine.onStep = (step, notes) => {
                this.notifyStep(id, step, notes);
            };
        }
        return engine;
    }

    public getPlayingStep(soundId: string): { step: number | null; notes: string[] } {
        return this.soundPlayingSteps.get(soundId) ?? { step: null, notes: [] };
    }

    public subscribeStep(soundId: string, listener: (step: number | null, notes: string[]) => void): () => void {
        let listeners = this.stepListeners.get(soundId);
        if (!listeners) {
            listeners = new Set();
            this.stepListeners.set(soundId, listeners);
        }
        listeners.add(listener);
        const curr = this.soundPlayingSteps.get(soundId) ?? { step: null, notes: [] };
        listener(curr.step, curr.notes);
        return () => {
            listeners?.delete(listener);
            if (listeners?.size === 0) {
                this.stepListeners.delete(soundId);
            }
        };
    }

    private notifyStep(soundId: string, step: number | null, notes: string[]) {
        this.soundPlayingSteps.set(soundId, { step, notes });
        const listeners = this.stepListeners.get(soundId);
        if (listeners) {
            listeners.forEach(l => l(step, notes));
        }
    }

    private applySoundParams(engine: AudioEngine, sound: SoundState, bus: TrackBus, mixItemId?: string, unmuteForPreview = false): boolean {
        engine.setVolume(!unmuteForPreview && sound.isMuted ? 0 : sound.volume);
        engine.setPan(sound.pan);
        engine.setFilter(sound.filterFreq, sound.filterQ);
        engine.setLowCut(sound.lowCutFreq ?? 20);
        engine.setStepChance(sound.chance ?? 1);
        engine.setDynamics(sound.dynamics ?? 0);
        // Updated calls to use new LFO properties
        engine.setVolLFO(sound.volLfoRate, sound.volLfoDepth, sound.volLfoType || 'sine', sound.volLfoPhaseOffset ?? 0);
        engine.setPanLFO(sound.panLfoRate, sound.panLfoDepth, sound.panLfoType || 'sine', sound.panLfoPhaseOffset ?? 0);
        engine.setAutoFilter(sound.autoFilterRate || 30, sound.autoFilterBaseFreq, sound.autoFilterOctaves, sound.autoFilterType || 'sine', sound.autoFilterPhaseOffset ?? 0);
        engine.setDetuneLFO(sound.detuneLfoRate ?? 30, sound.detuneLfoDepth ?? 0, sound.detuneLfoType || 'sine', sound.detuneLfoPhaseOffset ?? 0);

        engine.setReverb(sound.reverbAmount);
        engine.setGranulatorSend(sound.granulatorAmount ?? 0);
        this.updateBusGranulatorRouting(bus, mixItemId);
        if (unmuteForPreview && (sound.granulatorAmount ?? 0) > 0.001) {
            bus.activateGranulator();
            if (sound.isMuted) {
                bus.setGranulatorReverbBalance(Math.max(0, Math.min(1, sound.reverbAmount ?? 0)));
            }
        }
        engine.setDelay(sound.delayAmount, sound.delayTime ?? 0.25, sound.delayFeedback ?? 0.5);
        engine.setChorus(sound.chorusAmount);
        engine.setDistortion(sound.distortionAmount ?? 0);
        engine.setChebyshev(sound.chebyshevAmount ?? 0);
        const synthRecreated = engine.setSynthConfig(sound);
        const totalDetune = (sound.detune ?? 0) + (bus.transpose * 100);
        engine.setDetune(totalDetune);
        engine.setEnvelope({
            attack: sound.envAttack,
            decay: sound.envDecay,
            sustain: sound.envSustain,
            release: sound.envRelease
        });
        return Boolean(synthRecreated);
    }

    public async previewNoteStart(sound: SoundState, note: string, track?: Partial<TrackState>) {
        if (sound.sourceType === 'noise') return;

        let activeNotes = this.activePreviewNotes.get(sound.id);
        if (!activeNotes) {
            activeNotes = new Set();
            this.activePreviewNotes.set(sound.id, activeNotes);
        }
        activeNotes.add(note);

        if (!this.isInitialized || (Tone.getContext().state as string) !== 'running') {
            await this.initialize();
        }

        // Bail if the key was released while AudioContext was initializing
        if (!this.activePreviewNotes.get(sound.id)?.has(note)) {
            return;
        }

        if (track) {
            this.setTrackGain(track.gain ?? 0);
            this.setTrackTranspose(track.transpose ?? 0);
            this.setTrackSpatialize(track.spatialize ?? track.stereoWidth ?? 1);
            this.setTrackGlue(track.glue ?? 0);
            this.setTrackDrift(track.drift ?? 0);
            this.setTrackFog(track.fog ?? 0);
            this.setTrackFripp(track.fripp ?? 0);
            this.setTrackGranulator(getTrackGranulatorParams(track));
            this.setTrackReverb({
                decay: track.reverbDecay ?? 4,
                preDelay: track.reverbPreDelay ?? 0.01,
                lowCut: track.reverbLowCut ?? 20,
                highCut: track.reverbHighCut ?? 20000
            });
        }

        const engine = this.getEngine(sound.id);
        this.soundStates.set(sound.id, sound);
        this.engineMixItemIds.set(sound.id, undefined);
        const bus = this.getTrackBus();
        this.applySoundParams(engine, sound, bus, undefined, true);
        engine.triggerPreviewNote(note);
    }

    public previewNoteStop(soundId: string, note: string) {
        const activeNotes = this.activePreviewNotes.get(soundId);
        if (activeNotes) {
            activeNotes.delete(note);
            if (activeNotes.size === 0) {
                this.activePreviewNotes.delete(soundId);
            }
        }
        const engine = this.engines.get(soundId);
        engine?.releasePreviewNote(note);
    }

    private deferDisposeIdleEngine(engineId: string, sound: SoundState, explicitDelayMs?: number) {
        const engine = this.engines.get(engineId);
        if (!engine) return;

        this.engines.delete(engineId);
        this.previousSources.delete(engineId);
        this.engineGroupRampVersions.delete(engineId);

        const existing = this.pendingDisposalEngines.get(engineId);
        if (existing) {
            clearTimeout(existing.timer);
            if (existing.engine !== engine) {
                existing.engine.dispose();
            }
        }

        let delayMs: number;
        if (explicitDelayMs !== undefined) {
            delayMs = explicitDelayMs;
        } else {
            const releaseSec = Math.max(0.5, sound.envRelease ?? 2);
            const hasDelay = (sound.delayAmount ?? 0) > 0.001;
            const delayTailSec = hasDelay
                ? Math.min(8, (sound.delayTime ?? 0.25) * (1 + (sound.delayFeedback ?? 0.5) * 6))
                : 0;
            delayMs = Math.min(18000, Math.max(1500, Math.ceil((releaseSec + delayTailSec + 0.5) * 1000)));
        }

        const timer = setTimeout(() => {
            engine.dispose();
            this.pendingDisposalEngines.delete(engineId);
        }, delayMs);

        this.pendingDisposalEngines.set(engineId, { engine, timer });
    }

    public syncSoundState(sound: SoundState, isPlaying: boolean, mixItemId?: string, isGroupStandby?: boolean) {
        const engineId = mixItemId ? `${mixItemId}-${sound.id}` : sound.id;
        // Skip instantiating (or resurrecting a pending-disposal) AudioEngine for a sound
        // that is stopped, muted, or in group standby; it will be created on demand when active.
        if ((!isPlaying || sound.isMuted || isGroupStandby) && !this.engines.has(engineId)) {
            this.soundStates.set(engineId, sound);
            this.engineMixItemIds.set(engineId, mixItemId);
            return;
        }
        const engine = this.getEngine(sound.id, mixItemId);
        this.soundStates.set(engineId, sound);
        this.engineMixItemIds.set(engineId, mixItemId);
        const bus = this.getTrackBus(mixItemId);

        if (mixItemId && sound.groupId) {
            const ramp = this.groupGainRamps.get(`${mixItemId}:${sound.groupId}`);
            if (ramp && this.engineGroupRampVersions.get(engineId) !== ramp.version) {
                this.applyGroupRampToEngine(engineId, engine, ramp);
            }
        }

        const synthRecreated = this.applySoundParams(engine, sound, bus, mixItemId, false);

        if (!isPlaying || sound.isMuted) {
            engine.stop();
            this.previousSources.delete(engineId);
            if (sound.isMuted) {
                this.deferDisposeIdleEngine(engineId, sound, 1000);
            }
            return;
        }

        if (isGroupStandby) {
            engine.stopSequence();
            this.previousSources.delete(engineId);
            this.deferDisposeIdleEngine(engineId, sound);
            return;
        }

        let sourceConfigStr = '';
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let playArgs: any = null;

        // Compute sequence events for both tone and noise
        const totalDuration = sound.seqLengthRate;
        const validSteps = sound.stepConfigs.map((config, index) => ({ config, ratio: sound.stepRatios[index], stepIndex: index }))
            .filter(item => (typeof item.ratio === 'number' && item.ratio > 0) || item.ratio === '-');
        const isContinuous = validSteps.length === 0;
        const totalRatio = validSteps.reduce((sum, item) => {
            const r = item.ratio === '-' ? 1 : (item.ratio as number);
            return sum + r;
        }, 0);

        const isArp = sound.sourceType !== 'noise' && sound.playMode === 'arp';
        const arpPattern = sound.arpPattern ?? 'up-down';
        const arpTiming = sound.arpTiming ?? 'even';

        const events: Array<{ time: number, notes: string[], duration: number, stepIndex?: number }> = [];
        let currentTime = 0;

        if (isContinuous) {
            const notes = normalizeStepNotes(sound.stepConfigs[0]);
            const cycleDuration = totalDuration || 1;
            if (isArp && notes.length > 0) {
                const arpNotes = getArpNotes(notes, arpPattern);
                const timings = getArpTimings(arpNotes.length, cycleDuration, arpTiming);
                for (let i = 0; i < arpNotes.length; i++) {
                    events.push({
                        time: timings[i].offset,
                        notes: [arpNotes[i]],
                        duration: timings[i].duration,
                        stepIndex: 0
                    });
                }
            } else {
                events.push({
                    time: 0,
                    notes,
                    duration: cycleDuration,
                    ...(isArp ? { stepIndex: 0 } : {})
                });
            }
        } else if (totalRatio > 0 && validSteps.length > 0) {
            for (const step of validSteps) {
                const stepRatio = step.ratio === '-' ? 1 : (step.ratio as number);
                const stepDuration = stepRatio / totalRatio * totalDuration;
                const notes = step.ratio === '-' ? [] : normalizeStepNotes(step.config);
                if (isArp && notes.length > 0) {
                    const arpNotes = getArpNotes(notes, arpPattern);
                    const timings = getArpTimings(arpNotes.length, stepDuration, arpTiming);
                    for (let i = 0; i < arpNotes.length; i++) {
                        events.push({
                            time: currentTime + timings[i].offset,
                            notes: [arpNotes[i]],
                            duration: timings[i].duration,
                            stepIndex: step.stepIndex
                        });
                    }
                } else {
                    events.push({
                        time: currentTime,
                        notes,
                        duration: stepDuration,
                        stepIndex: step.stepIndex
                    });
                }
                currentTime += stepDuration;
            }
        }

        const noteLengthRatio = sound.noteLengthRatio ?? 1.0;

        if (sound.sourceType === 'noise') {
            sourceConfigStr = `noise-${totalDuration}-${JSON.stringify(sound.stepRatios)}-${noteLengthRatio}-${isContinuous}-${sound.slack}`;
            playArgs = {
                color: sound.noiseColor,
                events,
                loopLength: totalDuration || 1,
                noteLengthRatio,
                isContinuous,
                slack: sound.slack || 0,
                envelope: {
                    attack: sound.envAttack,
                    decay: sound.envDecay,
                    sustain: sound.envSustain,
                    release: sound.envRelease
                }
            };
        } else {
            // Build cache key based on EVERYTHING that changes the sequence structurally
            // (serialize normalized sounding notes, ignoring the UI's viewed keyboard octave)
            const normalizedSteps = sound.stepConfigs.map(cfg => normalizeStepNotes(cfg));
            const effectiveIsContinuous = isContinuous && !isArp;
            sourceConfigStr = `tone-${totalDuration}-${JSON.stringify(sound.stepRatios)}-${JSON.stringify(normalizedSteps)}-${sound.playMode}-${arpPattern}-${arpTiming}-${noteLengthRatio}-${effectiveIsContinuous}-${sound.slack}`;
            playArgs = {
                events,
                loopLength: totalDuration || 1,
                playMode: sound.playMode,
                noteLengthRatio,
                isContinuous: effectiveIsContinuous,
                slack: sound.slack || 0,
                envelope: {
                    attack: sound.envAttack,
                    decay: sound.envDecay,
                    sustain: sound.envSustain,
                    release: sound.envRelease
                }
            };
        }

        if (synthRecreated || this.previousSources.get(engineId) !== sourceConfigStr) {
            engine.play(sound.sourceType, playArgs);
            this.previousSources.set(engineId, sourceConfigStr);
        }
    }

    private updateBusGranulatorRouting(bus: TrackBus, mixItemId?: string) {
        let anyActive = false;
        let weightedReverb = 0;
        let totalWeight = 0;

        for (const [engineId, s] of this.soundStates.entries()) {
            const matchesTrack = this.engineMixItemIds.get(engineId) === mixItemId;
            if (!matchesTrack || s.isMuted) continue;
            const g = Math.max(0, Math.min(1, s.granulatorAmount ?? 0));
            if (g > 0.001) {
                anyActive = true;
                const weight = Math.sin(g * (Math.PI / 2)) * Math.max(0.05, s.volume ?? 0.5);
                weightedReverb += weight * Math.max(0, Math.min(1, s.reverbAmount ?? 0));
                totalWeight += weight;
            }
        }

        if (anyActive) {
            bus.activateGranulator();
            bus.setGranulatorReverbBalance(totalWeight > 0 ? weightedReverb / totalWeight : 0);
        }
    }

    public setOnSequenceEnd(soundId: string, callback: (() => void) | null, mixItemId?: string) {
        const engineId = mixItemId ? `${mixItemId}-${soundId}` : soundId;
        const engine = this.engines.get(engineId);
        if (engine) {
            engine.onSequenceEnd = callback;
        }
    }

    /** Stops a mix sound's engine if it exists, without creating (and initialising) one just to stop it. */
    public stopSound(soundId: string, mixItemId: string) {
        const engineId = `${mixItemId}-${soundId}`;
        const engine = this.engines.get(engineId);
        if (engine) engine.stop();
        this.previousSources.delete(engineId);
    }

    public cleanupEngines(activeIds: string[], delayMs = 1000) {
        const activeSet = new Set(activeIds);
        for (const [id] of this.soundStates.entries()) {
            if (!activeSet.has(id)) {
                this.soundStates.delete(id);
                this.engineMixItemIds.delete(id);
            }
        }
        for (const [id, pending] of this.pendingDisposalEngines.entries()) {
            if (!activeSet.has(id)) {
                clearTimeout(pending.timer);
                pending.engine.stop();
                if (delayMs <= 0) {
                    pending.engine.dispose();
                    this.pendingDisposalEngines.delete(id);
                } else {
                    const timer = setTimeout(() => {
                        pending.engine.dispose();
                        this.pendingDisposalEngines.delete(id);
                    }, delayMs);
                    this.pendingDisposalEngines.set(id, { engine: pending.engine, timer });
                }
            }
        }
        for (const [id, engine] of this.engines.entries()) {
            if (!activeSet.has(id)) {
                this.engines.delete(id);
                this.previousSources.delete(id);
                this.engineGroupRampVersions.delete(id);
                engine.stop();

                const existing = this.pendingDisposalEngines.get(id);
                if (existing) {
                    clearTimeout(existing.timer);
                    existing.engine.dispose();
                }

                if (delayMs <= 0) {
                    engine.dispose();
                } else {
                    const timer = setTimeout(() => {
                        engine.dispose();
                        this.pendingDisposalEngines.delete(id);
                    }, delayMs);

                    this.pendingDisposalEngines.set(id, { engine, timer });
                }
            }
        }
    }

    public removeEngine(id: string) {
        this.soundStates.delete(id);
        this.engineMixItemIds.delete(id);
        const pending = this.pendingDisposalEngines.get(id);
        if (pending) {
            clearTimeout(pending.timer);
            pending.engine.dispose();
            this.pendingDisposalEngines.delete(id);
        }
        const engine = this.engines.get(id);
        if (engine) {
            this.engines.delete(id);
            this.previousSources.delete(id);
            engine.stop();
            const timer = setTimeout(() => {
                engine.dispose();
                this.pendingDisposalEngines.delete(id);
            }, 500);
            this.pendingDisposalEngines.set(id, { engine, timer });
        }
    }

    public stopTrack(mixItemId?: string) {
        if (mixItemId) {
            this.clearGroupGains(mixItemId);
        }
        const bus = mixItemId ? this.trackBuses.get(mixItemId) : this.mainTrackBus;
        if (bus) {
            bus.stop();
        }
    }

    public stopAll() {
        this.activePreviewNotes.clear();
        for (const [, pending] of this.pendingDisposalEngines.entries()) {
            pending.engine.stop();
        }
        this.engines.forEach(engine => engine.stop());
        this.soundPlayingSteps.clear();
        this.stepListeners.forEach(listeners => {
            listeners.forEach(l => l(null, []));
        });
        this.previousSources.clear();
        if (this.mainTrackBus) {
            this.mainTrackBus.stop();
        }
        this.trackBuses.forEach(bus => bus.stop());
        if (Tone.getTransport().state === 'started') {
            Tone.getTransport().stop();
            Tone.getTransport().position = 0;
        }
    }

    public clearAll() {
        this.activePreviewNotes.clear();
        for (const [, pending] of this.pendingDisposalEngines.entries()) {
            clearTimeout(pending.timer);
            pending.engine.dispose();
        }
        this.pendingDisposalEngines.clear();
        this.engines.forEach(engine => engine.dispose());
        this.engines.clear();
        this.soundStates.clear();
        this.engineMixItemIds.clear();
        this.previousSources.clear();
        this.groupGainRamps.clear();
        this.engineGroupRampVersions.clear();
        this.trackBuses.forEach(bus => bus.dispose());
        this.trackBuses.clear();
        if (this.mainTrackBus) {
            this.mainTrackBus.dispose();
            this.mainTrackBus = null;
        }
        if (Tone.getTransport().state === 'started') {
            Tone.getTransport().stop();
            Tone.getTransport().position = 0;
        }
    }

    public cleanupTrackGains(activeMixItemIds: string[]) {
        const activeSet = new Set(activeMixItemIds);
        for (const [id, bus] of this.trackBuses.entries()) {
            if (!activeSet.has(id)) {
                this.clearGroupGains(id);
                const prefix = `${id}-`;
                for (const [engineId, engine] of this.engines.entries()) {
                    if (engineId.startsWith(prefix)) {
                        this.engines.delete(engineId);
                        this.soundStates.delete(engineId);
                        this.engineMixItemIds.delete(engineId);
                        this.previousSources.delete(engineId);
                        engine.stop();
                        engine.dispose();
                    }
                }
                for (const [engineId, pending] of this.pendingDisposalEngines.entries()) {
                    if (engineId.startsWith(prefix)) {
                        clearTimeout(pending.timer);
                        pending.engine.dispose();
                        this.pendingDisposalEngines.delete(engineId);
                    }
                }
                bus.dispose();
                this.trackBuses.delete(id);
            }
        }
    }

    private applyGroupRampToEngine(
        engineId: string,
        engine: AudioEngine,
        ramp: { startGain: number; targetGain: number; startTime: number; endTime: number; version: number }
    ) {
        const now = Tone.now();
        if (now >= ramp.endTime || ramp.endTime <= ramp.startTime) {
            engine.setGroupGain(ramp.targetGain, 0);
        } else {
            const progress = Math.max(0, Math.min(1, (now - ramp.startTime) / (ramp.endTime - ramp.startTime)));
            const current = ramp.startGain + (ramp.targetGain - ramp.startGain) * progress;
            engine.setGroupGain(ramp.targetGain, ramp.endTime - now, current);
        }
        this.engineGroupRampVersions.set(engineId, ramp.version);
    }

    public setGroupGain(mixItemId: string, groupId: string, targetGain: number, rampTime = 0, fromGain?: number) {
        const key = `${mixItemId}:${groupId}`;
        const now = Tone.now();
        const clampedTarget = Math.max(0, Math.min(1, targetGain));
        let startGain: number;
        if (fromGain !== undefined) {
            startGain = Math.max(0, Math.min(1, fromGain));
        } else {
            const existing = this.groupGainRamps.get(key);
            if (!existing) {
                startGain = clampedTarget;
            } else if (now >= existing.endTime || existing.endTime <= existing.startTime) {
                startGain = existing.targetGain;
            } else {
                const progress = Math.max(0, Math.min(1, (now - existing.startTime) / (existing.endTime - existing.startTime)));
                startGain = existing.startGain + (existing.targetGain - existing.startGain) * progress;
            }
        }
        const safeRamp = Math.max(0, rampTime);
        const ramp = {
            startGain,
            targetGain: clampedTarget,
            startTime: now,
            endTime: now + safeRamp,
            version: ++this.groupRampCounter
        };
        this.groupGainRamps.set(key, ramp);

        const prefix = `${mixItemId}-`;
        for (const [engineId, engine] of this.engines.entries()) {
            if (!engineId.startsWith(prefix)) continue;
            const sound = this.soundStates.get(engineId);
            if (sound?.groupId === groupId) {
                this.applyGroupRampToEngine(engineId, engine, ramp);
            }
        }
    }

    public clearGroupGains(mixItemId: string) {
        const keyPrefix = `${mixItemId}:`;
        for (const key of Array.from(this.groupGainRamps.keys())) {
            if (key.startsWith(keyPrefix)) {
                this.groupGainRamps.delete(key);
            }
        }
        const enginePrefix = `${mixItemId}-`;
        for (const engineId of Array.from(this.engineGroupRampVersions.keys())) {
            if (engineId.startsWith(enginePrefix)) {
                this.engineGroupRampVersions.delete(engineId);
            }
        }
    }

    public setTrackVolume(mixItemId: string, volume: number) {
        this.getTrackBus(mixItemId).setVolume(volume);
    }

    public fadeTrack(mixItemId: string, targetVolume: number, transitionTime: number) {
        this.getTrackBus(mixItemId).setVolume(targetVolume, Math.max(0.02, transitionTime));
    }

    public setMasterVolume(volume: number) {
        this.currentMasterVolume = volume;
        if (volume <= 0.01) {
            this.masterChannel.volume.rampTo(-Infinity, 0.1);
        } else {
            const db = Tone.gainToDb(volume) + MASTER_GAIN_DB;
            this.masterChannel.volume.rampTo(db, 0.1);
        }
    }
}

export const audioManager = AudioManager.getInstance();
