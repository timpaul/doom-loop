import * as Tone from 'tone';
import { ContinuousNoise } from './ContinuousNoise';

export type NoiseColor = 'white' | 'pink' | 'brown' | 'blue' | 'purple' | 'green';
export type ToneType = 'Low note' | 'Mid note' | 'High note' | 'Low chord' | 'Mid chord' | 'High chord';
export type SoundType = 'noise' | 'tone' | 'fm' | 'metal' | 'pluck' | 'kick' | 'gong';
export type GongMode = 'tap' | 'brush';
export type LFOModType = 'sine' | 'random';
export type OscillatorType = 'sine' | 'square' | 'triangle' | 'sawtooth' | 'fatsine' | 'fatsquare' | 'fattriangle' | 'fatsawtooth' | 'pulse' | 'pwm';

// Effects that are transparent when their amount is 0, and so can be removed from the
// signal chain to save CPU. (Distortion uses a permanent 1/3 trim gain matching Tone.Distortion(0)'s
// -9.54 dB level so bypassing the WaveShaper at amount 0 is completely seamless and avoids
// Tone.Distortion's hard ±0.001 dead-zone crossover distortion on quiet tails.)
type BypassableEffect = 'chorus' | 'chebyshev' | 'distortion' | 'delay' | 'vibrato';

interface EffectSlot {
    node: Tone.ToneAudioNode | null;
    bypassable: BypassableEffect | null; // null = always wired into the chain
    wanted: boolean; // effect is currently set to a non-zero amount
    wired: boolean; // effect is currently connected into the chain
    bypassTimer: ReturnType<typeof setTimeout> | null;
}

// Wait for wet/depth ramps (0.1s) to reach 0 before unwiring, so bypassing is silent
const BYPASS_DELAY_MS = 250;

/**
 * MetalSynth uses 6 FMOscillators. By default, Tone.MetalSynth calls osc.start() and osc.stop()
 * on every single note trigger, which churns WebAudio OscillatorNodes and breaks PolySynth voice pooling
 * and garbage collection (causing runaway node allocation, note drops, and infinite loops in Tone.Timeline).
 * ContinuousMetalSynth keeps its 6 oscillators running continuously while active, and gates them cleanly
 * via its internal amplitude/filter envelope, eliminating all audio node churn and voice lifecycle hangs.
 */
class ContinuousMetalSynth extends Tone.MetalSynth {
    private oscillatorsStarted = false;

    public startOscillators() {
        if (!this.oscillatorsStarted) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (this as any)._oscillators.forEach((osc: any) => {
                try {
                    osc.start();
                } catch {
                    // Ignore if already started
                }
            });
            this.oscillatorsStarted = true;
        }
    }

    public stopOscillators() {
        if (this.oscillatorsStarted) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (this as any)._oscillators.forEach((osc: any) => {
                try {
                    osc.stop();
                } catch {
                    // Ignore if already stopped
                }
            });
            this.oscillatorsStarted = false;
        }
    }

    protected _triggerEnvelopeAttack(time: number, velocity: number = 1): this {
        this.startOscillators();
        this.envelope.triggerAttack(time, velocity);
        return this;
    }

    protected _triggerEnvelopeRelease(time: number): this {
        this.envelope.triggerRelease(time);
        return this;
    }
}

/**
 * Enables voice stealing on a Tone.PolySynth.
 * Tone.js PolySynth by default does not implement voice stealing: when maxPolyphony is reached,
 * it drops notes and prints "Max polyphony exceeded. Note dropped."
 * This helper intercepts _getNextAvailableVoice to steal the oldest releasing voice
 * (or oldest active voice) so that rapid notes or chords with long release tails never drop.
 */
function enableVoiceStealing(polySynth: Tone.PolySynth) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const synth = polySynth as any;
    const origGetNext = synth._getNextAvailableVoice.bind(synth);
    synth._getNextAvailableVoice = () => {
        const voice = origGetNext();
        if (voice) return voice;
        if (synth._activeVoices && synth._activeVoices.length > 0) {
            // Prefer stealing a voice that is already released (ringing out in release tail)
            let idx = synth._activeVoices.findIndex((v: any) => v.released);
            if (idx === -1) idx = 0; // fallback to oldest active note
            const stolen = synth._activeVoices.splice(idx, 1)[0];
            return stolen.voice;
        }
        return undefined;
    };
}

/**
 * Acoustic-inspired Gong / Singing Bowl synthesizer voice.
 * Models four physical elements:
 * 1. Low-end fundamental body that decays faster than the singing mid-range.
 * 2. Long-resonating mid-range singing partials (2.0x and 2.756x inharmonic bronze modes)
 *    with subtle beating pairs so the sustain breathes organically rather than sounding static.
 * 3. Short high-frequency strike/tap transient (5.404x overtone + bandpass noise burst),
 *    velocity- and brightness-sensitive.
 * 4. Optional 'brush' mode adding a soft circularly-modulated rim-scraping friction noise
 *    that smoothly excites the singing resonance.
 */
class GongVoice {
    private output: Tone.Gain;
    private lowOsc: Tone.Oscillator;
    private lowEnv: Tone.AmplitudeEnvelope;

    private mid1A: Tone.Oscillator;
    private mid1B: Tone.Oscillator;
    private mid2A: Tone.Oscillator;
    private mid2B: Tone.Oscillator;
    private mid1Gain: Tone.Gain;
    private mid2Gain: Tone.Gain;
    private midEnv: Tone.AmplitudeEnvelope;

    // Lazily created only in 'tap' mode so 'brush' voices don't burn CPU on unused tap nodes
    private tapOsc: Tone.Oscillator | null = null;
    private tapNoise: Tone.Noise | null = null;
    private tapFilter: Tone.Filter | null = null;
    private tapMix: Tone.Gain | null = null;
    private tapEnv: Tone.AmplitudeEnvelope | null = null;

    // Lazily created only in 'brush' mode so 'tap' voices don't burn CPU on unused brush noise/LFOs
    private brushNoise: Tone.Noise | null = null;
    private brushFilter: Tone.Filter | null = null;
    private brushAirNoise: Tone.Noise | null = null;
    private brushAirFilter: Tone.Filter | null = null;
    private brushAirGain: Tone.Gain | null = null;
    private brushModGain: Tone.Gain | null = null;
    private brushLfo: Tone.LFO | null = null;
    private brushEnv: Tone.AmplitudeEnvelope | null = null;

    private started = false;
    private disposed = false;
    private idleTimer: ReturnType<typeof setTimeout> | null = null;
    private mode: GongMode = 'tap';
    private brightness = 0.45;
    private detuneCents = 0;
    private baseFreq = 220;
    private envelope = { attack: 0.03, decay: 2.0, sustain: 0.35, release: 18.0 };

    constructor(mode: GongMode = 'tap', brightness = 0.45) {
        this.mode = mode;
        this.brightness = Math.max(0, Math.min(1, brightness));
        this.output = new Tone.Gain(0.7);

        // 1. Low fundamental body (decays faster than mid resonance)
        this.lowOsc = new Tone.Oscillator({ type: 'sine', frequency: 220 });
        this.lowEnv = new Tone.AmplitudeEnvelope({ attack: 0.015, decay: 1.5, sustain: 0.15, release: 6.0 });
        this.lowOsc.chain(this.lowEnv, this.output);

        // 2. Long-resonating mid-range singing partials with subtle acoustic beating
        this.mid1A = new Tone.Oscillator({ type: 'sine', frequency: 440 });
        this.mid1B = new Tone.Oscillator({ type: 'sine', frequency: 440.75 });
        this.mid2A = new Tone.Oscillator({ type: 'sine', frequency: 606.3 });
        this.mid2B = new Tone.Oscillator({ type: 'sine', frequency: 607.65 });
        this.mid1Gain = new Tone.Gain(0.32);
        this.mid2Gain = new Tone.Gain(0.22);
        this.midEnv = new Tone.AmplitudeEnvelope({ attack: 0.04, decay: 2.5, sustain: 0.45, release: 18.0 });
        this.mid1A.connect(this.mid1Gain);
        this.mid1B.connect(this.mid1Gain);
        this.mid2A.connect(this.mid2Gain);
        this.mid2B.connect(this.mid2Gain);
        this.mid1Gain.connect(this.midEnv);
        this.mid2Gain.connect(this.midEnv);
        this.midEnv.connect(this.output);

        this.syncModeChains();
        this.applyConfig();
    }

    private ensureTapChain() {
        if (this.tapOsc || this.disposed) return;
        this.tapOsc = new Tone.Oscillator({ type: 'sine', frequency: 1188 });
        this.tapNoise = new Tone.Noise('pink');
        this.tapFilter = new Tone.Filter({ type: 'bandpass', frequency: 2400, Q: 3.5 });
        this.tapMix = new Tone.Gain(0.28);
        this.tapEnv = new Tone.AmplitudeEnvelope({ attack: 0.002, decay: 0.055, sustain: 0, release: 0.07 });
        this.tapOsc.connect(this.tapMix);
        this.tapNoise.chain(this.tapFilter, this.tapMix);
        this.tapMix.chain(this.tapEnv, this.output);
        if (this.started) {
            this.tapOsc.start();
            this.tapNoise.start();
        }
    }

    private disposeTapChain() {
        if (this.tapOsc) { try { this.tapOsc.stop(); } catch { /* ignore */ } this.tapOsc.dispose(); this.tapOsc = null; }
        if (this.tapNoise) { try { this.tapNoise.stop(); } catch { /* ignore */ } this.tapNoise.dispose(); this.tapNoise = null; }
        if (this.tapFilter) { this.tapFilter.dispose(); this.tapFilter = null; }
        if (this.tapMix) { this.tapMix.dispose(); this.tapMix = null; }
        if (this.tapEnv) { this.tapEnv.dispose(); this.tapEnv = null; }
    }

    private ensureBrushChain() {
        if (this.brushNoise || this.disposed) return;
        this.brushNoise = new Tone.Noise('pink');
        this.brushFilter = new Tone.Filter({ type: 'bandpass', frequency: 900, Q: 5.5 });
        this.brushAirNoise = new Tone.Noise('white');
        this.brushAirFilter = new Tone.Filter({ type: 'bandpass', frequency: 3800, Q: 1.6 });
        this.brushAirGain = new Tone.Gain(0.11);
        this.brushModGain = new Tone.Gain(0);
        this.brushLfo = new Tone.LFO({ frequency: 0.68, min: 0.06, max: 0.2 });
        this.brushLfo.connect(this.brushModGain.gain);
        this.brushEnv = new Tone.AmplitudeEnvelope({ attack: 1.4, decay: 0.8, sustain: 0.7, release: 3.5 });
        this.brushNoise.chain(this.brushFilter, this.brushModGain);
        this.brushAirNoise.chain(this.brushAirFilter, this.brushAirGain, this.brushModGain);
        this.brushModGain.chain(this.brushEnv, this.output);
        if (this.started) {
            this.brushNoise.start();
            this.brushAirNoise.start();
            this.brushLfo.start();
        }
    }

    private disposeBrushChain() {
        if (this.brushNoise) { try { this.brushNoise.stop(); } catch { /* ignore */ } this.brushNoise.dispose(); this.brushNoise = null; }
        if (this.brushFilter) { this.brushFilter.dispose(); this.brushFilter = null; }
        if (this.brushAirNoise) { try { this.brushAirNoise.stop(); } catch { /* ignore */ } this.brushAirNoise.dispose(); this.brushAirNoise = null; }
        if (this.brushAirFilter) { this.brushAirFilter.dispose(); this.brushAirFilter = null; }
        if (this.brushAirGain) { this.brushAirGain.dispose(); this.brushAirGain = null; }
        if (this.brushModGain) { this.brushModGain.dispose(); this.brushModGain = null; }
        if (this.brushLfo) { try { this.brushLfo.stop(); } catch { /* ignore */ } this.brushLfo.dispose(); this.brushLfo = null; }
        if (this.brushEnv) { this.brushEnv.dispose(); this.brushEnv = null; }
    }

    private syncModeChains() {
        if (this.mode === 'brush') {
            this.disposeTapChain();
            this.ensureBrushChain();
        } else {
            this.disposeBrushChain();
            this.ensureTapChain();
        }
    }

    private clearIdleTimer() {
        if (this.idleTimer !== null) {
            clearTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }

    private scheduleIdleStop(releaseStartTime: number) {
        this.clearIdleTimer();
        const rel = Math.max(0.5, this.envelope.release);
        const waitSec = Math.max(0, releaseStartTime - Tone.immediate()) + rel + 0.5;
        this.idleTimer = setTimeout(() => {
            this.idleTimer = null;
            this.stopOscillators();
        }, Math.ceil(waitSec * 1000));
    }

    public connect(dest: Tone.ToneAudioNode) {
        this.output.connect(dest);
    }

    public disconnect() {
        try { this.output.disconnect(); } catch { /* ignore */ }
    }

    private ensureStarted() {
        if (this.started || this.disposed) return;
        this.lowOsc.start();
        this.mid1A.start();
        this.mid1B.start();
        this.mid2A.start();
        this.mid2B.start();
        this.tapOsc?.start();
        this.tapNoise?.start();
        this.brushNoise?.start();
        this.brushAirNoise?.start();
        this.brushLfo?.start();
        this.started = true;
    }

    public stopOscillators() {
        this.clearIdleTimer();
        if (!this.started || this.disposed) return;
        try { this.lowOsc.stop(); } catch { /* ignore */ }
        try { this.mid1A.stop(); } catch { /* ignore */ }
        try { this.mid1B.stop(); } catch { /* ignore */ }
        try { this.mid2A.stop(); } catch { /* ignore */ }
        try { this.mid2B.stop(); } catch { /* ignore */ }
        try { this.tapOsc?.stop(); } catch { /* ignore */ }
        try { this.tapNoise?.stop(); } catch { /* ignore */ }
        try { this.brushNoise?.stop(); } catch { /* ignore */ }
        try { this.brushAirNoise?.stop(); } catch { /* ignore */ }
        try { this.brushLfo?.stop(); } catch { /* ignore */ }
        this.started = false;
    }

    public setConfig(mode: GongMode, brightness: number) {
        const modeChanged = this.mode !== mode;
        this.mode = mode;
        this.brightness = Math.max(0, Math.min(1, brightness));
        if (modeChanged) {
            this.syncModeChains();
        }
        this.applyConfig();
        if (modeChanged) {
            this.applyPitch(this.baseFreq);
        }
    }

    public setEnvelope(env: { attack: number; decay: number; sustain: number; release: number }) {
        this.envelope = { ...env };
        this.applyConfig();
    }

    public setDetune(cents: number) {
        this.detuneCents = cents;
        this.applyPitch(this.baseFreq);
    }

    private applyConfig() {
        const isBrush = this.mode === 'brush';
        const rel = Math.max(0.5, this.envelope.release);
        const att = Math.max(0.004, this.envelope.attack);
        const dec = Math.max(0.1, this.envelope.decay);
        const sus = Math.max(0, Math.min(1, this.envelope.sustain));

        // Low body decays faster than mid-range resonance
        this.lowEnv.set({
            attack: isBrush ? Math.max(0.9, att) : Math.min(0.06, att + 0.01),
            decay: Math.max(0.25, rel * 0.32),
            sustain: isBrush ? Math.min(0.45, sus * 0.6) : Math.min(0.18, sus * 0.25),
            release: Math.max(0.4, rel * 0.36)
        });

        // Mid-range singing resonance holds for the full release
        this.midEnv.set({
            attack: isBrush ? Math.max(1.2, att) : Math.max(0.02, Math.min(0.18, att + 0.025)),
            decay: Math.max(0.5, dec),
            sustain: isBrush ? Math.max(0.55, sus) : Math.max(0.25, sus * 0.7),
            release: rel
        });

        // Brightness controls upper singing overtone and tap transient balance
        this.mid1Gain.gain.value = 0.28 + (1 - this.brightness) * 0.08;
        this.mid2Gain.gain.value = 0.1 + this.brightness * 0.26;

        if (this.tapMix && this.tapEnv) {
            this.tapMix.gain.value = isBrush ? 0.03 * this.brightness : (0.1 + this.brightness * 0.32);
            this.tapEnv.set({
                attack: 0.002,
                decay: 0.035 + this.brightness * 0.045,
                sustain: 0,
                release: 0.05
            });
        }

        if (this.brushAirGain && this.brushAirFilter && this.brushEnv) {
            this.brushAirGain.gain.value = 0.08 + this.brightness * 0.12;
            this.brushAirFilter.frequency.value = 2800 + this.brightness * 2800;
            this.brushEnv.set({
                attack: Math.max(0.8, att),
                decay: 0.6,
                sustain: 0.75,
                release: Math.min(4.0, Math.max(0.8, rel * 0.28))
            });
        }
    }

    private applyPitch(freq: number, time?: number) {
        this.baseFreq = freq;
        const detuneFactor = Math.pow(2, this.detuneCents / 1200);
        const f0 = Math.max(30, Math.min(4000, freq * detuneFactor));
        const fMid1 = Math.min(12000, f0 * 2.0);
        const fMid2 = Math.min(14000, f0 * 2.756);
        const fTap = Math.min(16000, f0 * 5.404);
        const fTapNoise = Math.max(600, Math.min(10000, f0 * (4.5 + this.brightness * 4.0)));
        const fBrush = Math.max(350, Math.min(4600, f0 * (2.6 + this.brightness * 1.4)));

        if (time !== undefined) {
            this.lowOsc.frequency.setValueAtTime(f0, time);
            this.mid1A.frequency.setValueAtTime(fMid1, time);
            this.mid1B.frequency.setValueAtTime(fMid1 + 0.75, time);
            this.mid2A.frequency.setValueAtTime(fMid2, time);
            this.mid2B.frequency.setValueAtTime(fMid2 + 1.35, time);
            this.tapOsc?.frequency.setValueAtTime(fTap, time);
            this.tapFilter?.frequency.setValueAtTime(fTapNoise, time);
            this.brushFilter?.frequency.setValueAtTime(fBrush, time);
        } else {
            this.lowOsc.frequency.value = f0;
            this.mid1A.frequency.value = fMid1;
            this.mid1B.frequency.value = fMid1 + 0.75;
            this.mid2A.frequency.value = fMid2;
            this.mid2B.frequency.value = fMid2 + 1.35;
            if (this.tapOsc) this.tapOsc.frequency.value = fTap;
            if (this.tapFilter) this.tapFilter.frequency.value = fTapNoise;
            if (this.brushFilter) this.brushFilter.frequency.value = fBrush;
        }
    }

    public triggerAttack(note: string, time: number, velocity = 1) {
        if (this.disposed) return;
        this.clearIdleTimer();
        this.ensureStarted();
        const freq = Tone.Frequency(note).toFrequency();
        this.applyPitch(freq, time);
        const v = Math.max(0.05, Math.min(1, velocity));
        this.lowEnv.triggerAttack(time, v);
        this.midEnv.triggerAttack(time, v);
        if (this.mode === 'tap') {
            this.tapEnv?.triggerAttackRelease(0.04, time, v * v);
        } else {
            this.brushEnv?.triggerAttack(time, v);
        }
    }

    public triggerRelease(time: number) {
        if (this.disposed || !this.started) return;
        this.lowEnv.triggerRelease(time);
        this.midEnv.triggerRelease(time);
        if (this.mode === 'brush') {
            this.brushEnv?.triggerRelease(time);
        }
        this.scheduleIdleStop(time);
    }

    public triggerAttackRelease(note: string, duration: number, time: number, velocity = 1) {
        if (this.disposed) return;
        this.clearIdleTimer();
        this.ensureStarted();
        const freq = Tone.Frequency(note).toFrequency();
        this.applyPitch(freq, time);
        const v = Math.max(0.05, Math.min(1, velocity));
        const holdDur = this.mode === 'brush' ? Math.max(0.6, duration) : Math.min(0.25, Math.max(0.04, duration));
        this.lowEnv.triggerAttackRelease(holdDur, time, v);
        this.midEnv.triggerAttackRelease(holdDur, time, v);
        if (this.mode === 'tap') {
            this.tapEnv?.triggerAttackRelease(0.04, time, v * v);
        } else {
            this.brushEnv?.triggerAttackRelease(holdDur, time, v);
        }
        this.scheduleIdleStop(time + holdDur);
    }

    public dispose() {
        this.disposed = true;
        this.stopOscillators();
        this.lowOsc.dispose();
        this.lowEnv.dispose();
        this.mid1A.dispose();
        this.mid1B.dispose();
        this.mid2A.dispose();
        this.mid2B.dispose();
        this.mid1Gain.dispose();
        this.mid2Gain.dispose();
        this.midEnv.dispose();
        this.disposeTapChain();
        this.disposeBrushChain();
        this.output.dispose();
    }
}

export class AudioEngine {
    public channel: Tone.Channel;

    // Generators (lazily instantiated on demand so unused synth/noise nodes cost zero CPU/RAM)
    private noise: ContinuousNoise | null = null;
    private noiseFilter: Tone.Filter | null = null; // For custom noise colors
    private noiseEnv: Tone.AmplitudeEnvelope | null = null;
    private polySynth: Tone.PolySynth | null = null;
    private metalVoices: ContinuousMetalSynth[] = [];
    private gongVoices: GongVoice[] = [];
    private gongVoiceIdx = 0;

    // Effects
    private lowCutFilter: Tone.Filter;
    private filter: Tone.Filter;
    private autoFilter: Tone.AutoFilter;
    private volLfoGain: Tone.Gain;
    private volLfo: Tone.LFO;
    private panner: Tone.Panner;
    private panLfo: Tone.LFO;

    // Random modulation runner state (smooth random glides without resetting on unrelated slider edits)
    private randomPanSignal: Tone.Signal<'number'>;
    private volRandomRunner: { timeout: ReturnType<typeof setTimeout> | null; nextAt: number } = { timeout: null, nextAt: 0 };
    private panRandomRunner: { timeout: ReturnType<typeof setTimeout> | null; nextAt: number } = { timeout: null, nextAt: 0 };
    private filterRandomRunner: { timeout: ReturnType<typeof setTimeout> | null; nextAt: number } = { timeout: null, nextAt: 0 };
    private detuneRandomRunner: { timeout: ReturnType<typeof setTimeout> | null; nextAt: number } = { timeout: null, nextAt: 0 };

    private volRandomParams = { rate: 30, depth: 0 };
    private panRandomParams = { rate: 30, depth: 0 };
    private filterRandomParams = { rate: 30, minFreq: 20000, octaves: 0 };
    private detuneRandomParams = { rate: 30, depth: 0 };
    private currentRandomDetuneOffset = 0;

    // Detune LFO via Vibrato effect (Sine mode, lazily instantiated)
    private vibrato: Tone.Vibrato | null = null;

    // Track current LFO types to know when to re-route
    private currentVolLfoType: LFOModType = 'sine';
    private currentPanLfoType: LFOModType = 'sine';
    private currentFilterLfoType: LFOModType = 'sine';
    private currentDetuneLfoType: LFOModType = 'sine';

    private groupGain: Tone.Gain;
    private dryGain: Tone.Gain;
    private reverbSendGain: Tone.Gain;
    private granulatorSendGain: Tone.Gain;
    private currentReverbAmount = 0;
    private currentGranulatorAmount = 0;
    private delay: Tone.FeedbackDelay | null = null;
    private chorus: Tone.Chorus | null = null;
    private distortionTrim: Tone.Gain;
    private distortion: Tone.WaveShaper | null = null;
    private chebyshev: Tone.Chebyshev | null = null;

    private currentSource: SoundType | null = null;
    private currentSynthVoice: SoundType | null = null;
    private currentOscType: OscillatorType = 'sine';
    private isContinuous = false;
    private stepChance = 1;
    private dynamics = 0;
    private sequencePart: Tone.Part | null = null;
    private sequenceEventId: number | null = null;
    private sequenceEndEventId: number | null = null;
    public onSequenceEnd: (() => void) | null = null;
    public onStep: ((stepIndex: number | null, playingNotes: string[]) => void) | null = null;
    public currentPlayingStep: number | null = null;
    public currentPlayingNotes: string[] = [];
    private stepTimers: Set<ReturnType<typeof setTimeout>> = new Set();
    private isInitialized = false;
    private isDisposed = false;
    // Incremented by every play()/stop() so a play() still awaiting initialisation can tell it has been superseded.
    private playToken = 0;
    private currentEnvelopeStr = "";

    // Ordered effect chain between volLfoGain and panner. Bypassable effects start
    // unwired because they are created with an amount of 0.
    private effectSlots: EffectSlot[] = [];

    constructor(
        outputDestination: Tone.ToneAudioNode = Tone.getDestination(),
        reverbDestination?: Tone.ToneAudioNode,
        granulatorDestination?: Tone.ToneAudioNode
    ) {
        // Create effects
        this.lowCutFilter = new Tone.Filter({ type: 'highpass', frequency: 20, rolloff: -12, Q: 0.5 });
        this.filter = new Tone.Filter({ type: 'lowpass', frequency: 20000 }); // open by default so AutoFilter works
        this.autoFilter = new Tone.AutoFilter({ frequency: 1, depth: 1, baseFrequency: 100, octaves: 4, type: 'sine' }).start();
        this.autoFilter.filter.set({ type: 'lowpass' });

        this.volLfoGain = new Tone.Gain(0); // Intrinsic gain 0, fully driven by LFO
        this.volLfo = new Tone.LFO({ frequency: 1, min: 1, max: 1 }).start();
        this.volLfo.connect(this.volLfoGain.gain);

        this.panLfo = new Tone.LFO({ frequency: 1, min: 0, max: 0 }).start();

        // Random modulation signal for Pan (permanently connected so connectSignal never wipes out base pan)
        this.randomPanSignal = new Tone.Signal(0);

        this.groupGain = new Tone.Gain(1);
        this.dryGain = new Tone.Gain(1);
        this.reverbSendGain = new Tone.Gain(0);
        this.granulatorSendGain = new Tone.Gain(0);
        // Preserves Tone.Distortion(0)'s exact 1/3 (-9.54 dB) level with pure linear gain
        this.distortionTrim = new Tone.Gain(1 / 3);

        // Channel alternatives for Volume and Pan
        this.channel = new Tone.Channel({ volume: 0, pan: 0 }); // Keeping just for routing volume currently, could be simplified to Gain

        // Dedicated Panner at the end of the chain
        this.panner = new Tone.Panner(0);
        this.panLfo.connect(this.panner.pan);
        this.randomPanSignal.connect(this.panner.pan);

        // Chain effects - note the panner is LAST before output.
        // Only always-on stages are instantiated and connected here; bypassable effects
        // (chorus, chebyshev, delay, vibrato) are lazily instantiated on demand when
        // their amount becomes > 0, avoiding heavy WaveShaper/Delay allocations on startup.
        const slot = (node: Tone.ToneAudioNode | null, bypassable: BypassableEffect | null): EffectSlot =>
            ({ node, bypassable, wanted: false, wired: bypassable === null, bypassTimer: null });
        this.effectSlots = [
            slot(this.volLfoGain, null),
            slot(null, 'chorus'),
            slot(null, 'chebyshev'),
            slot(null, 'distortion'),
            slot(this.distortionTrim, null),
            slot(null, 'delay'),
            slot(null, 'vibrato'),
            slot(this.panner, null),
        ];
        this.channel.chain(this.lowCutFilter, this.filter, this.autoFilter, this.volLfoGain);
        this.panner.connect(this.groupGain);
        this.groupGain.connect(this.dryGain);
        this.dryGain.connect(outputDestination);
        this.groupGain.connect(this.reverbSendGain);
        if (reverbDestination) {
            this.reverbSendGain.connect(reverbDestination);
        }
        this.groupGain.connect(this.granulatorSendGain);
        if (granulatorDestination) {
            this.granulatorSendGain.connect(granulatorDestination);
        }
        this.rebuildEffectChain();
    }

    private setSlotNode(effect: BypassableEffect, node: Tone.ToneAudioNode) {
        const slot = this.effectSlots.find(s => s.bypassable === effect);
        if (slot) slot.node = node;
    }

    private ensureDelay(): Tone.FeedbackDelay {
        if (!this.delay) {
            this.delay = new Tone.FeedbackDelay({ delayTime: "8n", feedback: 0.5, wet: 0, maxDelay: 5 });
            this.setSlotNode('delay', this.delay);
        }
        return this.delay;
    }

    private ensureChorus(): Tone.Chorus {
        if (!this.chorus) {
            this.chorus = new Tone.Chorus({ frequency: 1.5, delayTime: 3.5, depth: 0.7, wet: 0 });
            this.setSlotNode('chorus', this.chorus);
        }
        return this.chorus;
    }

    private ensureDistortion(): Tone.WaveShaper {
        if (!this.distortion) {
            // Odd length (4097) ensures an exact x=0 center sample with no zero-crossing step
            this.distortion = new Tone.WaveShaper(x => x, 4097);
            this.distortion.oversample = '2x';
            this.setSlotNode('distortion', this.distortion);
        }
        return this.distortion;
    }

    private ensureChebyshev(): Tone.Chebyshev {
        if (!this.chebyshev) {
            this.chebyshev = new Tone.Chebyshev({ order: 50, wet: 0 });
            this.setSlotNode('chebyshev', this.chebyshev);
        }
        return this.chebyshev;
    }

    private ensureVibrato(): Tone.Vibrato {
        if (!this.vibrato) {
            this.vibrato = new Tone.Vibrato({ frequency: 1, depth: 0, wet: 1 });
            this.setSlotNode('vibrato', this.vibrato);
        }
        return this.vibrato;
    }

    private ensureNoiseChain() {
        if (!this.noise || !this.noiseFilter || !this.noiseEnv) {
            this.noiseFilter = new Tone.Filter({ type: 'allpass' });
            this.noiseEnv = new Tone.AmplitudeEnvelope({
                attack: 0.5,
                decay: 0.1,
                sustain: 1.0,
                release: 2.0
            });
            if (this.currentEnvelopeStr) {
                try {
                    this.noiseEnv.set(JSON.parse(this.currentEnvelopeStr));
                } catch { /* ignore */ }
            }
            this.noise = new ContinuousNoise("brown");
            this.noise.chain(this.noiseFilter, this.noiseEnv, this.channel);
        }
    }

    private rebuildEffectChain() {
        if (this.isDisposed) return;

        // Disconnect outputs of all slots except panner (panner remains connected to outputDestination)
        for (let i = 0; i < this.effectSlots.length - 1; i++) {
            const node = this.effectSlots[i].node;
            if (!node) continue;
            try {
                node.disconnect();
            } catch {
                // Ignore if not connected
            }
        }

        // Connect active slots in order
        const activeSlots = this.effectSlots.filter(s => s.wired && s.node !== null);
        for (let i = 0; i < activeSlots.length - 1; i++) {
            activeSlots[i].node!.connect(activeSlots[i + 1].node!);
        }
    }

    private setEffectWanted(effect: BypassableEffect, wanted: boolean) {
        const slot = this.effectSlots.find(s => s.bypassable === effect);
        if (!slot) return;

        slot.wanted = wanted;

        if (wanted) {
            if (slot.bypassTimer) {
                clearTimeout(slot.bypassTimer);
                slot.bypassTimer = null;
            }
            if (!slot.wired) {
                slot.wired = true;
                this.rebuildEffectChain();
            }
        } else {
            if (!slot.wired) return;
            if (!slot.bypassTimer) {
                slot.bypassTimer = setTimeout(() => {
                    slot.bypassTimer = null;
                    if (!this.isDisposed && !slot.wanted && slot.wired) {
                        slot.wired = false;
                        this.rebuildEffectChain();
                    }
                }, BYPASS_DELAY_MS);
            }
        }
    }

    private static reverbBufferCache: Map<string, AudioBuffer> = new Map();
    private static readonly MAX_REVERB_CACHE = 24;

    public static resetSharedReverb() {
        AudioEngine.reverbBufferCache.clear();
    }

    /**
     * Synchronously generates (and caches) a stereo exponential-decay impulse response
     * matching Tone.Reverb's decay curve without spawning an OfflineAudioContext.
     *
     * Tone.Reverb uses timeConstant = ln(decay + 1) / ln(200), so for long decays (e.g. 16-17.5s)
     * the tail falls below -108 dB well before `decay` seconds. Truncating once the envelope
     * passes 12.5 time constants (~-108.6 dB) with a smooth fade-out avoids making ConvolverNode
     * run FFT convolution over many seconds of inaudible digital silence.
     */
    public static getOrGenerateReverbBuffer(decay: number, preDelay = 0.01): AudioBuffer | null {
        const clampedDecay = Math.max(0.05, decay);
        const clampedPreDelay = Math.max(0, preDelay);
        const key = `${clampedDecay.toFixed(2)}_${clampedPreDelay.toFixed(3)}`;

        const cached = AudioEngine.reverbBufferCache.get(key);
        if (cached) {
            // Refresh LRU order
            AudioEngine.reverbBufferCache.delete(key);
            AudioEngine.reverbBufferCache.set(key, cached);
            return cached;
        }

        try {
            const sampleRate = Tone.getContext().sampleRate || 48000;
            const timeConstant = Math.log(clampedDecay + 1) / Math.log(200);
            const effectiveDecay = Math.min(clampedDecay, Math.max(0.5, timeConstant * 12.5));
            const totalDuration = clampedPreDelay + effectiveDecay;
            const totalSamples = Math.max(256, Math.ceil(totalDuration * sampleRate));
            const preDelaySamples = Math.min(totalSamples - 1, Math.floor(clampedPreDelay * sampleRate));
            const decaySamples = Math.max(1, totalSamples - preDelaySamples);
            const fadeStartIdx = Math.floor(decaySamples * 0.9);
            const fadeLen = Math.max(1, decaySamples - fadeStartIdx);
            const fadeStartGain = Math.exp(-(fadeStartIdx / sampleRate) / timeConstant);
            const invTauSr = 1 / (timeConstant * sampleRate);

            const buffer = Tone.getContext().createBuffer(2, totalSamples, sampleRate);
            const chL = buffer.getChannelData(0);
            const chR = buffer.getChannelData(1);

            for (let i = 0; i < decaySamples; i++) {
                let env: number;
                if (i < fadeStartIdx) {
                    env = Math.exp(-i * invTauSr);
                } else {
                    const t = (i - fadeStartIdx) / fadeLen;
                    env = fadeStartGain * (1 - t);
                }
                const idx = preDelaySamples + i;
                chL[idx] = (Math.random() * 2 - 1) * env;
                chR[idx] = (Math.random() * 2 - 1) * env;
            }

            if (AudioEngine.reverbBufferCache.size >= AudioEngine.MAX_REVERB_CACHE) {
                const oldestKey = AudioEngine.reverbBufferCache.keys().next().value;
                if (oldestKey !== undefined) {
                    AudioEngine.reverbBufferCache.delete(oldestKey);
                }
            }
            AudioEngine.reverbBufferCache.set(key, buffer);
            return buffer;
        } catch {
            return null;
        }
    }

    public static async warmSharedReverb(): Promise<AudioBuffer | null> {
        return AudioEngine.getOrGenerateReverbBuffer(4, 0.01);
    }

    public async initialize() {
        this.isInitialized = true;
    }

    public setReverbDestination(reverbDestination: Tone.ToneAudioNode | null) {
        try {
            this.reverbSendGain.disconnect();
        } catch {
            // Ignore
        }
        if (reverbDestination) {
            this.reverbSendGain.connect(reverbDestination);
        }
    }

    public setGranulatorDestination(granulatorDestination: Tone.ToneAudioNode | null) {
        try {
            this.granulatorSendGain.disconnect();
        } catch {
            // Ignore
        }
        if (granulatorDestination) {
            this.granulatorSendGain.connect(granulatorDestination);
        }
    }

    public setOutputDestination(outputDestination: Tone.ToneAudioNode) {
        try {
            this.dryGain.disconnect();
        } catch {
            // Ignore
        }
        this.dryGain.connect(outputDestination);
    }

    public dispose() {
        this.isDisposed = true;
        for (const slot of this.effectSlots) {
            if (slot.bypassTimer) {
                clearTimeout(slot.bypassTimer);
                slot.bypassTimer = null;
            }
        }
        this.stop();
        this.noise?.dispose();
        this.noiseFilter?.dispose();
        this.noiseEnv?.dispose();
        this.polySynth?.dispose();
        this.metalVoices.forEach(voice => {
            voice.stopOscillators();
            voice.disconnect();
            voice.dispose();
        });
        this.metalVoices = [];
        this.gongVoices.forEach(voice => {
            voice.disconnect();
            voice.dispose();
        });
        this.gongVoices = [];
        this.lowCutFilter.dispose();
        this.filter.dispose();
        this.autoFilter.dispose();
        this.volLfoGain.dispose();
        this.volLfo.dispose();
        this.panLfo.dispose();
        this.vibrato?.dispose();
        this.randomPanSignal.dispose();
        this.clearRandomRunner(this.volRandomRunner);
        this.clearRandomRunner(this.panRandomRunner);
        this.clearRandomRunner(this.filterRandomRunner);
        this.clearRandomRunner(this.detuneRandomRunner);

        if (this.sequencePart) {
            this.sequencePart.dispose();
            this.sequencePart = null;
        }
        if (this.sequenceEventId !== null) {
            Tone.getTransport().clear(this.sequenceEventId);
            this.sequenceEventId = null;
        }
        if (this.sequenceEndEventId !== null) {
            Tone.getTransport().clear(this.sequenceEndEventId);
            this.sequenceEndEventId = null;
        }
        this.onSequenceEnd = null;
        this.clearStepTimers();
        this.onStep?.(null, []);
        this.onStep = null;

        this.groupGain.dispose();
        this.dryGain.dispose();
        this.reverbSendGain.dispose();
        this.granulatorSendGain.dispose();
        this.delay?.dispose();
        this.chorus?.dispose();
        this.distortion?.dispose();
        this.distortionTrim.dispose();
        this.chebyshev?.dispose();
        this.panner.dispose();
        this.channel.dispose();
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    public play(sourceType: SoundType, value: any) {
        this.playToken++;
        // Warm/attach reverb asynchronously without stalling note trigger
        if (!this.isInitialized) {
            this.initialize();
        }
        if (this.isDisposed) return;

        this.stop(); // Stop current playing

        this.currentSource = sourceType;

        if (sourceType === 'noise') {
            this.ensureNoiseChain();
            const noise = this.noise!;
            const noiseFilter = this.noiseFilter!;
            const noiseEnv = this.noiseEnv!;
            const { color, events, loopLength, noteLengthRatio = 1.0, isContinuous = false, slack = 0, envelope } = value as { color: NoiseColor, events?: Array<{ time: number, notes: string[], duration: number, stepIndex?: number }>, loopLength?: number, noteLengthRatio?: number, isContinuous?: boolean, slack?: number, envelope: { attack: number, decay: number, sustain: number, release: number } };
            this.isContinuous = isContinuous;

            // Native Tone.js noise types
            if (color === 'white' || color === 'pink' || color === 'brown') {
                noise.type = color;
                noiseFilter.type = 'allpass'; // No filtering needed
            } else {
                // Approximate custom colors
                noise.type = 'white';
                if (color === 'blue') {
                    noiseFilter.set({ type: 'highpass', frequency: 1000, rolloff: -12 });
                } else if (color === 'purple') {
                    noiseFilter.set({ type: 'highpass', frequency: 2000, rolloff: -24 });
                } else if (color === 'green') {
                    noiseFilter.set({ type: 'bandpass', frequency: 500, Q: 2 });
                }
            }
            noiseEnv.set(envelope);
            noise.start();

            if (events && events.length > 0 && loopLength !== undefined) {
                if (isContinuous) {
                    noiseEnv.triggerAttack();
                } else {
                    if (slack > 0) {
                        let stepIndex = 0;
                        const scheduleNextStep = (time: number) => {
                            if (!events || events.length === 0) return;
                            const event = events[stepIndex];
                            
                            if (typeof event.stepIndex === 'number') {
                                this.scheduleStepNotification(event.stepIndex, [], time);
                            }

                            if (event.notes && event.notes.length > 0 && this.passesStepChance()) {
                                const playDuration = Math.max(0.01, event.duration * noteLengthRatio);
                                noiseEnv.triggerAttackRelease(playDuration, time, this.sampleVelocity());
                            }
                            
                            const randomFactor = Math.pow(2, (Math.random() * 2 - 1) * slack);
                            const nextDuration = event.duration * randomFactor;
                            const isLastStep = stepIndex === events.length - 1;
                            stepIndex = (stepIndex + 1) % events.length;

                            if (isLastStep) {
                                this.sequenceEndEventId = Tone.getTransport().scheduleOnce((endTime) => {
                                    this.sequenceEndEventId = null;
                                    this.scheduleSequenceEnd(endTime);
                                }, "+" + nextDuration);
                            }
                            this.sequenceEventId = Tone.getTransport().scheduleOnce(scheduleNextStep, "+" + nextDuration);
                        };

                        if (Tone.getTransport().state !== 'started') Tone.getTransport().start();
                        this.sequenceEventId = Tone.getTransport().scheduleOnce(scheduleNextStep, "+" + 0.05);
                    } else {
                        const partEvents: any[] = events.map(e => ({ ...e }));
                        if (loopLength > 0) {
                            const endMarkerTime = loopLength > 0.1 ? loopLength - 0.01 : loopLength * 0.95;
                            partEvents.push({
                                time: endMarkerTime,
                                notes: [],
                                duration: 0.005,
                                isEndMarker: true
                            });
                        }
                        this.sequencePart = new Tone.Part((time, event: any) => {
                            if (event.isEndMarker) {
                                this.scheduleSequenceEnd(time);
                                return;
                            }
                            if (typeof event.stepIndex === 'number') {
                                this.scheduleStepNotification(event.stepIndex, [], time);
                            }
                            if (event.notes && event.notes.length > 0 && this.passesStepChance()) {
                                const playDuration = Math.max(0.01, event.duration * noteLengthRatio);
                                noiseEnv.triggerAttackRelease(playDuration, time, this.sampleVelocity());
                            }
                        }, partEvents);

                        this.sequencePart.loop = true;
                        this.sequencePart.loopEnd = loopLength;

                        const isTransportRunning = Tone.getTransport().state === 'started';
                        const startTime = (isTransportRunning && Tone.getTransport().seconds >= 0.05) ? Tone.getTransport().seconds + 0.05 : 0;
                        this.sequencePart.start(startTime);

                        if (!isTransportRunning) {
                            Tone.getTransport().start();
                        }
                    }
                }
            } else {
                noiseEnv.triggerAttack();
            }
        } else if (sourceType === 'metal') {
            // Expecting value to be: { events: [...], loopLength: number, playMode: string, noteLengthRatio: number, isContinuous: boolean, envelope: { ... } }
            const { events, loopLength, playMode, noteLengthRatio = 1.0, isContinuous = false, slack = 0, envelope } = value as { events: Array<{ time: number, notes: string[], duration: number, stepIndex?: number }>, loopLength: number, playMode: 'chord' | 'random' | 'arp', noteLengthRatio?: number, isContinuous?: boolean, slack?: number, envelope: { attack: number, decay: number, sustain: number, release: number } };
            this.isContinuous = isContinuous;

            this.setEnvelope(envelope);

            if (this.metalVoices.length > 0 && events.length > 0) {
                if (isContinuous) {
                    if (playMode === 'random' && events[0].notes.length > 0) {
                        const randomNote = events[0].notes[Math.floor(Math.random() * events[0].notes.length)];
                        this.metalVoices[0].triggerAttack(randomNote, Tone.now());
                    } else {
                        events[0].notes.slice(0, this.metalVoices.length).forEach((note, i) => {
                            this.metalVoices[i].triggerAttack(note, Tone.now());
                        });
                    }
                } else {
                    if (slack > 0) {
                        let stepIndex = 0;
                        let metalVoiceIdx = 0;
                        const scheduleNextStep = (time: number) => {
                            if (!events || events.length === 0 || this.metalVoices.length === 0) return;
                            const event = events[stepIndex];
                            
                            let notesPlaying: string[] = [];
                            if (event.notes && event.notes.length > 0) {
                                const playDuration = Math.max(0.01, event.duration * noteLengthRatio);
                                if (playMode === 'random') {
                                    if (this.passesStepChance()) {
                                        const randomNote = event.notes[Math.floor(Math.random() * event.notes.length)];
                                        notesPlaying = [randomNote];
                                        this.metalVoices[0].triggerAttackRelease(randomNote, playDuration, time, this.sampleVelocity());
                                    }
                                } else if (playMode === 'arp') {
                                    if (this.passesStepChance()) {
                                        const note = event.notes[0];
                                        notesPlaying = [note];
                                        const voice = this.metalVoices[metalVoiceIdx % this.metalVoices.length];
                                        metalVoiceIdx = (metalVoiceIdx + 1) % this.metalVoices.length;
                                        voice.triggerAttackRelease(note, playDuration, time, this.sampleVelocity());
                                    }
                                } else {
                                    const chosenNotes = this.filterNotesByChance(event.notes);
                                    notesPlaying = chosenNotes;
                                    chosenNotes.slice(0, this.metalVoices.length).forEach((note: string, i: number) => {
                                        this.metalVoices[i].triggerAttackRelease(note, playDuration, time, this.sampleVelocity());
                                    });
                                }
                            }

                            if (typeof event.stepIndex === 'number') {
                                this.scheduleStepNotification(event.stepIndex, notesPlaying, time);
                            }
                            
                            const randomFactor = Math.pow(2, (Math.random() * 2 - 1) * slack);
                            const nextDuration = event.duration * randomFactor;
                            const isLastStep = stepIndex === events.length - 1;
                            stepIndex = (stepIndex + 1) % events.length;

                            if (isLastStep) {
                                this.sequenceEndEventId = Tone.getTransport().scheduleOnce((endTime) => {
                                    this.sequenceEndEventId = null;
                                    this.scheduleSequenceEnd(endTime);
                                }, "+" + nextDuration);
                            }
                            this.sequenceEventId = Tone.getTransport().scheduleOnce(scheduleNextStep, "+" + nextDuration);
                        };

                        if (Tone.getTransport().state !== 'started') Tone.getTransport().start();
                        this.sequenceEventId = Tone.getTransport().scheduleOnce(scheduleNextStep, "+" + 0.05);
                    } else {
                        const partEvents: any[] = events.map(e => ({ ...e }));
                        if (loopLength > 0) {
                            const endMarkerTime = loopLength > 0.1 ? loopLength - 0.01 : loopLength * 0.95;
                            partEvents.push({
                                time: endMarkerTime,
                                notes: [],
                                duration: 0.005,
                                isEndMarker: true
                            });
                        }
                        let metalVoiceIdx = 0;
                        this.sequencePart = new Tone.Part((time, event: any) => {
                            if (event.isEndMarker) {
                                this.scheduleSequenceEnd(time);
                                return;
                            }
                            let notesPlaying: string[] = [];
                            if (event.notes && event.notes.length > 0 && this.metalVoices.length > 0) {
                                const playDuration = Math.max(0.01, event.duration * noteLengthRatio);
                                if (playMode === 'random') {
                                    if (this.passesStepChance()) {
                                        const randomNote = event.notes[Math.floor(Math.random() * event.notes.length)];
                                        notesPlaying = [randomNote];
                                        this.metalVoices[0].triggerAttackRelease(randomNote, playDuration, time, this.sampleVelocity());
                                    }
                                } else if (playMode === 'arp') {
                                    if (this.passesStepChance()) {
                                        const note = event.notes[0];
                                        notesPlaying = [note];
                                        const voice = this.metalVoices[metalVoiceIdx % this.metalVoices.length];
                                        metalVoiceIdx = (metalVoiceIdx + 1) % this.metalVoices.length;
                                        voice.triggerAttackRelease(note, playDuration, time, this.sampleVelocity());
                                    }
                                } else {
                                    const chosenNotes = this.filterNotesByChance(event.notes);
                                    notesPlaying = chosenNotes;
                                    chosenNotes.slice(0, this.metalVoices.length).forEach((note: string, i: number) => {
                                        this.metalVoices[i].triggerAttackRelease(note, playDuration, time, this.sampleVelocity());
                                    });
                                }
                            }
                            if (typeof event.stepIndex === 'number') {
                                this.scheduleStepNotification(event.stepIndex, notesPlaying, time);
                            }
                        }, partEvents);

                        this.sequencePart.loop = true;
                        this.sequencePart.loopEnd = loopLength;

                        const isTransportRunning = Tone.getTransport().state === 'started';
                        const startTime = (isTransportRunning && Tone.getTransport().seconds >= 0.05) ? Tone.getTransport().seconds + 0.05 : 0;
                        this.sequencePart.start(startTime);

                        if (!isTransportRunning) {
                            Tone.getTransport().start();
                        }
                    }
                }
            }
        } else if (sourceType === 'gong') {
            const { events, loopLength, playMode, noteLengthRatio = 1.0, isContinuous = false, slack = 0, envelope } = value as { events: Array<{ time: number, notes: string[], duration: number, stepIndex?: number }>, loopLength: number, playMode: 'chord' | 'random' | 'arp', noteLengthRatio?: number, isContinuous?: boolean, slack?: number, envelope: { attack: number, decay: number, sustain: number, release: number } };
            this.isContinuous = isContinuous;
            this.setEnvelope(envelope);

            const triggerGongNotes = (notes: string[], playDuration: number, time: number) => {
                if (this.gongVoices.length === 0) return;
                for (const note of notes) {
                    const voice = this.gongVoices[this.gongVoiceIdx % this.gongVoices.length];
                    this.gongVoiceIdx = (this.gongVoiceIdx + 1) % this.gongVoices.length;
                    voice.triggerAttackRelease(note, playDuration, time, this.sampleVelocity());
                }
            };

            if (this.gongVoices.length > 0 && events.length > 0) {
                if (isContinuous) {
                    if (playMode === 'random' && events[0].notes.length > 0) {
                        const randomNote = events[0].notes[Math.floor(Math.random() * events[0].notes.length)];
                        this.gongVoices[0].triggerAttack(randomNote, Tone.now(), this.sampleVelocity());
                    } else {
                        events[0].notes.slice(0, this.gongVoices.length).forEach((note, i) => {
                            this.gongVoices[i].triggerAttack(note, Tone.now(), this.sampleVelocity());
                        });
                    }
                } else if (slack > 0) {
                    let stepIndex = 0;
                    const scheduleNextStep = (time: number) => {
                        if (!events || events.length === 0 || this.gongVoices.length === 0) return;
                        const event = events[stepIndex];
                        let notesPlaying: string[] = [];
                        if (event.notes && event.notes.length > 0) {
                            const playDuration = Math.max(0.05, event.duration * noteLengthRatio);
                            if (playMode === 'random') {
                                if (this.passesStepChance()) {
                                    const randomNote = event.notes[Math.floor(Math.random() * event.notes.length)];
                                    notesPlaying = [randomNote];
                                    triggerGongNotes(notesPlaying, playDuration, time);
                                }
                            } else if (playMode === 'arp') {
                                if (this.passesStepChance()) {
                                    notesPlaying = [event.notes[0]];
                                    triggerGongNotes(notesPlaying, playDuration, time);
                                }
                            } else {
                                const chosenNotes = this.filterNotesByChance(event.notes);
                                if (chosenNotes.length > 0) {
                                    notesPlaying = chosenNotes;
                                    triggerGongNotes(chosenNotes, playDuration, time);
                                }
                            }
                        }
                        if (typeof event.stepIndex === 'number') {
                            this.scheduleStepNotification(event.stepIndex, notesPlaying, time);
                        }
                        const randomFactor = Math.pow(2, (Math.random() * 2 - 1) * slack);
                        const nextDuration = event.duration * randomFactor;
                        const isLastStep = stepIndex === events.length - 1;
                        stepIndex = (stepIndex + 1) % events.length;
                        if (isLastStep) {
                            this.sequenceEndEventId = Tone.getTransport().scheduleOnce((endTime) => {
                                this.sequenceEndEventId = null;
                                this.scheduleSequenceEnd(endTime);
                            }, "+" + nextDuration);
                        }
                        this.sequenceEventId = Tone.getTransport().scheduleOnce(scheduleNextStep, "+" + nextDuration);
                    };
                    if (Tone.getTransport().state !== 'started') Tone.getTransport().start();
                    this.sequenceEventId = Tone.getTransport().scheduleOnce(scheduleNextStep, "+" + 0.05);
                } else {
                    const partEvents: any[] = events.map(e => ({ ...e }));
                    if (loopLength > 0) {
                        const endMarkerTime = loopLength > 0.1 ? loopLength - 0.01 : loopLength * 0.95;
                        partEvents.push({
                            time: endMarkerTime,
                            notes: [],
                            duration: 0.005,
                            isEndMarker: true
                        });
                    }
                    this.sequencePart = new Tone.Part((time, event: any) => {
                        if (event.isEndMarker) {
                            this.scheduleSequenceEnd(time);
                            return;
                        }
                        let notesPlaying: string[] = [];
                        if (event.notes && event.notes.length > 0) {
                            const playDuration = Math.max(0.05, event.duration * noteLengthRatio);
                            if (playMode === 'random') {
                                if (this.passesStepChance()) {
                                    const randomNote = event.notes[Math.floor(Math.random() * event.notes.length)];
                                    notesPlaying = [randomNote];
                                    triggerGongNotes(notesPlaying, playDuration, time);
                                }
                            } else if (playMode === 'arp') {
                                if (this.passesStepChance()) {
                                    notesPlaying = [event.notes[0]];
                                    triggerGongNotes(notesPlaying, playDuration, time);
                                }
                            } else {
                                const chosenNotes = this.filterNotesByChance(event.notes);
                                if (chosenNotes.length > 0) {
                                    notesPlaying = chosenNotes;
                                    triggerGongNotes(chosenNotes, playDuration, time);
                                }
                            }
                        }
                        if (typeof event.stepIndex === 'number') {
                            this.scheduleStepNotification(event.stepIndex, notesPlaying, time);
                        }
                    }, partEvents);

                    this.sequencePart.loop = true;
                    this.sequencePart.loopEnd = loopLength;
                    const isTransportRunning = Tone.getTransport().state === 'started';
                    const startTime = (isTransportRunning && Tone.getTransport().seconds >= 0.05) ? Tone.getTransport().seconds + 0.05 : 0;
                    this.sequencePart.start(startTime);
                    if (!isTransportRunning) {
                        Tone.getTransport().start();
                    }
                }
            }
        } else if (sourceType === 'tone' || sourceType === 'fm' || sourceType === 'pluck' || sourceType === 'kick') {
            // Expecting value to be: { events: [...], loopLength: number, playMode: string, noteLengthRatio: number, isContinuous: boolean, envelope: { ... } }
            const { events, loopLength, playMode, noteLengthRatio = 1.0, isContinuous = false, slack = 0, envelope } = value as { events: Array<{ time: number, notes: string[], duration: number, stepIndex?: number }>, loopLength: number, playMode: 'chord' | 'random' | 'arp', noteLengthRatio?: number, isContinuous?: boolean, slack?: number, envelope: { attack: number, decay: number, sustain: number, release: number } };
            this.isContinuous = isContinuous;

            // Apply envelope to synthesizer
            this.setEnvelope(envelope);

            if (events.length > 0 && this.polySynth) {
                if (isContinuous) {
                    if (playMode === 'random' && events[0].notes.length > 0) {
                        const randomNote = events[0].notes[Math.floor(Math.random() * events[0].notes.length)];
                        this.polySynth?.triggerAttack([randomNote], Tone.now());
                    } else if (events[0].notes.length > 0) {
                        this.polySynth?.triggerAttack(events[0].notes, Tone.now());
                    }
                } else {
                    if (slack > 0) {
                        let stepIndex = 0;
                        const scheduleNextStep = (time: number) => {
                            if (!events || events.length === 0) return;
                            const event = events[stepIndex];
                            
                            let notesPlaying: string[] = [];
                            if (event.notes && event.notes.length > 0) {
                                const playDuration = Math.max(0.01, event.duration * noteLengthRatio);
                                if (playMode === 'random') {
                                    if (this.passesStepChance()) {
                                        const randomNote = event.notes[Math.floor(Math.random() * event.notes.length)];
                                        notesPlaying = [randomNote];
                                        this.polySynth?.triggerAttackRelease([randomNote], playDuration, time, this.sampleVelocity());
                                    }
                                } else {
                                    const chosenNotes = this.filterNotesByChance(event.notes);
                                    if (chosenNotes.length > 0) {
                                        notesPlaying = chosenNotes;
                                        this.polySynth?.triggerAttackRelease(chosenNotes, playDuration, time, this.sampleVelocity());
                                    }
                                }
                            }

                            if (typeof event.stepIndex === 'number') {
                                this.scheduleStepNotification(event.stepIndex, notesPlaying, time);
                            }
                            
                            const randomFactor = Math.pow(2, (Math.random() * 2 - 1) * slack);
                            const nextDuration = event.duration * randomFactor;
                            const isLastStep = stepIndex === events.length - 1;
                            stepIndex = (stepIndex + 1) % events.length;

                            if (isLastStep) {
                                this.sequenceEndEventId = Tone.getTransport().scheduleOnce((endTime) => {
                                    this.sequenceEndEventId = null;
                                    this.scheduleSequenceEnd(endTime);
                                }, "+" + nextDuration);
                            }
                            this.sequenceEventId = Tone.getTransport().scheduleOnce(scheduleNextStep, "+" + nextDuration);
                        };

                        if (Tone.getTransport().state !== 'started') Tone.getTransport().start();
                        this.sequenceEventId = Tone.getTransport().scheduleOnce(scheduleNextStep, "+" + 0.05);
                    } else {
                        const partEvents: any[] = events.map(e => ({ ...e }));
                        if (loopLength > 0) {
                            const endMarkerTime = loopLength > 0.1 ? loopLength - 0.01 : loopLength * 0.95;
                            partEvents.push({
                                time: endMarkerTime,
                                notes: [],
                                duration: 0.005,
                                isEndMarker: true
                            });
                        }
                        this.sequencePart = new Tone.Part((time, event: any) => {
                            if (event.isEndMarker) {
                                this.scheduleSequenceEnd(time);
                                return;
                            }
                            let notesPlaying: string[] = [];
                            if (event.notes && event.notes.length > 0) {
                                const playDuration = Math.max(0.01, event.duration * noteLengthRatio);
                                if (playMode === 'random') {
                                    if (this.passesStepChance()) {
                                        const randomNote = event.notes[Math.floor(Math.random() * event.notes.length)];
                                        notesPlaying = [randomNote];
                                        this.polySynth?.triggerAttackRelease([randomNote], playDuration, time, this.sampleVelocity());
                                    }
                                } else {
                                    const chosenNotes = this.filterNotesByChance(event.notes);
                                    if (chosenNotes.length > 0) {
                                        notesPlaying = chosenNotes;
                                        this.polySynth?.triggerAttackRelease(chosenNotes, playDuration, time, this.sampleVelocity());
                                    }
                                }
                            }
                            if (typeof event.stepIndex === 'number') {
                                this.scheduleStepNotification(event.stepIndex, notesPlaying, time);
                            }
                        }, partEvents);

                        this.sequencePart.loop = true;
                        this.sequencePart.loopEnd = loopLength;

                        const isTransportRunning = Tone.getTransport().state === 'started';
                        const startTime = (isTransportRunning && Tone.getTransport().seconds >= 0.05) ? Tone.getTransport().seconds + 0.05 : 0;
                        this.sequencePart.start(startTime);

                        if (!isTransportRunning) {
                            Tone.getTransport().start();
                        }
                    }
                }
            }
        }

        this.syncRandomLfoTimers();
    }

    public setStepChance(chance: number) {
        this.stepChance = Math.max(0, Math.min(1, chance));
    }

    public setDynamics(dynamics: number) {
        this.dynamics = Math.max(0, Math.min(1, dynamics));
    }

    private sampleVelocity(): number {
        if (this.dynamics <= 0.001) return 1;
        // Uniformly vary attack velocity down to ~15% at max dynamics for natural touch
        return 1 - Math.random() * this.dynamics * 0.85;
    }

    private passesStepChance(): boolean {
        if (this.stepChance >= 1) return true;
        if (this.stepChance <= 0) return false;
        return Math.random() < this.stepChance;
    }

    private filterNotesByChance(notes: string[]): string[] {
        if (this.stepChance >= 1) return [...notes];
        if (this.stepChance <= 0) return [];
        return notes.filter(() => Math.random() < this.stepChance);
    }

    private scheduleStepNotification(stepIndex: number, playingNotes: string[], time: number) {
        if (!this.onStep) return;
        if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
        const currentToken = this.playToken;
        const delayMs = Math.max(0, (time - Tone.immediate()) * 1000);
        const timer = setTimeout(() => {
            this.stepTimers.delete(timer);
            if (this.playToken === currentToken) {
                this.currentPlayingStep = stepIndex;
                this.currentPlayingNotes = playingNotes;
                this.onStep?.(stepIndex, playingNotes);
            }
        }, delayMs);
        this.stepTimers.add(timer);
    }

    private scheduleSequenceEnd(time: number) {
        if (!this.onSequenceEnd) return;
        const currentToken = this.playToken;
        const delayMs = Math.max(0, (time - Tone.immediate()) * 1000);
        const timer = setTimeout(() => {
            this.stepTimers.delete(timer);
            if (this.playToken === currentToken) {
                this.onSequenceEnd?.();
            }
        }, delayMs);
        this.stepTimers.add(timer);
    }

    private clearStepTimers() {
        this.stepTimers.forEach(t => clearTimeout(t));
        this.stepTimers.clear();
        this.currentPlayingStep = null;
        this.currentPlayingNotes = [];
    }

    public triggerPreviewNote(note: string) {
        if (this.isDisposed) return;
        if (!this.isInitialized) {
            this.initialize();
        }
        const now = Tone.now();
        if (this.currentSynthVoice === 'metal') {
            if (this.metalVoices.length > 0) {
                this.metalVoices[0].triggerAttack(note, now);
            }
        } else if (this.currentSynthVoice === 'gong') {
            if (this.gongVoices.length > 0) {
                const voice = this.gongVoices[this.gongVoiceIdx % this.gongVoices.length];
                this.gongVoiceIdx = (this.gongVoiceIdx + 1) % this.gongVoices.length;
                voice.triggerAttack(note, now, this.sampleVelocity());
            }
        } else if (this.polySynth) {
            this.polySynth.triggerAttack([note], now);
        }
    }

    public releasePreviewNote(note: string) {
        if (this.isDisposed) return;
        const now = Tone.now();
        if (this.currentSynthVoice === 'metal') {
            if (this.metalVoices.length > 0) {
                this.metalVoices[0].triggerRelease(now);
            }
        } else if (this.currentSynthVoice === 'gong') {
            this.gongVoices.forEach(voice => voice.triggerRelease(now));
        } else if (this.polySynth) {
            this.polySynth.triggerRelease([note], now);
        }
    }

    public stopSequence() {
        this.playToken++;
        if (this.sequencePart) {
            this.sequencePart.stop();
            this.sequencePart.dispose();
            this.sequencePart = null;
        }
        if (this.sequenceEventId !== null) {
            Tone.getTransport().clear(this.sequenceEventId);
            this.sequenceEventId = null;
        }
        if (this.sequenceEndEventId !== null) {
            Tone.getTransport().clear(this.sequenceEndEventId);
            this.sequenceEndEventId = null;
        }
        this.onSequenceEnd = null;
        this.clearStepTimers();
        this.onStep?.(null, []);

        if (this.currentSource === 'noise') {
            this.noiseEnv?.triggerRelease();
        } else if (this.isContinuous) {
            if (this.currentSource === 'metal') {
                this.metalVoices.forEach(voice => voice.stopOscillators());
            } else if (this.currentSource === 'gong') {
                const now = Tone.now();
                this.gongVoices.forEach(voice => voice.triggerRelease(now));
            } else if (this.currentSource !== null) {
                this.polySynth?.releaseAll();
            }
            this.isContinuous = false;
        }
        this.stopRandomLfos();
    }

    public stop() {
        this.playToken++;
        this.isContinuous = false;
        if (this.sequencePart) {
            this.sequencePart.stop();
            this.sequencePart.dispose();
            this.sequencePart = null;
        }
        if (this.sequenceEventId !== null) {
            Tone.getTransport().clear(this.sequenceEventId);
            this.sequenceEventId = null;
        }
        if (this.sequenceEndEventId !== null) {
            Tone.getTransport().clear(this.sequenceEndEventId);
            this.sequenceEndEventId = null;
        }
        this.onSequenceEnd = null;
        this.clearStepTimers();
        this.onStep?.(null, []);

        if (this.currentSource === 'noise') {
            this.noiseEnv?.triggerRelease();
            if (this.noiseEnv && this.noise) {
                const releaseTime = Tone.Time(this.noiseEnv.get().release).toSeconds();
                setTimeout(() => {
                    if (this.currentSource !== 'noise' && !this.isDisposed) this.noise?.stop();
                }, releaseTime * 1000);
            }
        } else if (this.currentSource === 'metal') {
            this.metalVoices.forEach(voice => voice.stopOscillators());
        } else if (this.currentSource === 'gong') {
            this.gongVoices.forEach(voice => voice.stopOscillators());
        } else if (this.currentSource !== null) {
            this.polySynth?.releaseAll();
        }
        this.currentSource = null;
        this.stopRandomLfos();
    }

    public setVolume(volume: number) {
        // Map 0-1 linear volume to decibels for Tone.js
        // If volume is 0, practically mute it
        if (volume <= 0.01) {
            this.channel.volume.rampTo(-Infinity, 0.1);
        } else {
            // log scale for human hearing
            const db = Tone.gainToDb(volume);
            this.channel.volume.rampTo(db, 0.1);
        }
    }

    public setGroupGain(gain: number, rampTime = 0, fromGain?: number) {
        if (this.isDisposed) return;
        const clamped = Math.max(0, Math.min(1, gain));
        const now = Tone.now();
        this.groupGain.gain.cancelScheduledValues(now);
        if (rampTime > 0) {
            const start = fromGain !== undefined ? Math.max(0, Math.min(1, fromGain)) : this.groupGain.gain.value;
            this.groupGain.gain.setValueAtTime(start, now);
            this.groupGain.gain.linearRampToValueAtTime(clamped, now + rampTime);
        } else {
            this.groupGain.gain.setValueAtTime(clamped, now);
        }
    }

    public setFilter(frequency: number, q: number = 1) {
        // Only apply if user changes it to something audible, else let it pass
        if (frequency < 18000) {
            this.filter.set({ frequency, Q: q, type: 'bandpass' });
        } else {
            this.filter.set({ frequency: 20000, type: 'lowpass' });
        }
    }

    public setLowCut(frequency: number) {
        const clamped = Math.max(20, Math.min(2000, frequency || 20));
        this.lowCutFilter.frequency.rampTo(clamped, 0.05);
    }

    private clearRandomRunner(runner: { timeout: ReturnType<typeof setTimeout> | null; nextAt: number }) {
        if (runner.timeout !== null) {
            clearTimeout(runner.timeout);
            runner.timeout = null;
            runner.nextAt = 0;
        }
    }

    private getRandomIntervalMs(rateSeconds: number): number {
        const effectiveRate = rateSeconds > 0 ? rateSeconds : 30;
        return Math.max(50, (effectiveRate / 4) * 1000);
    }

    private scheduleRandomRunner(
        runner: { timeout: ReturnType<typeof setTimeout> | null; nextAt: number },
        active: boolean,
        getRate: () => number,
        stepFn: (rampSeconds: number) => void
    ) {
        if (!active || this.currentSource === null || this.isDisposed) {
            this.clearRandomRunner(runner);
            return;
        }

        const tick = () => {
            runner.timeout = null;
            if (this.isDisposed || this.currentSource === null) return;
            const currentIntervalMs = this.getRandomIntervalMs(getRate());
            const rampSeconds = (currentIntervalMs / 1000) * 0.8;
            stepFn(rampSeconds);
            runner.nextAt = performance.now() + currentIntervalMs;
            runner.timeout = setTimeout(tick, currentIntervalMs);
        };

        const intervalMs = this.getRandomIntervalMs(getRate());
        if (runner.timeout !== null) {
            // Already running: only pull timer in if Cycle was shortened below remaining wait
            const remainingMs = runner.nextAt - performance.now();
            if (remainingMs <= intervalMs) {
                return;
            }
            clearTimeout(runner.timeout);
            runner.nextAt = performance.now() + intervalMs;
            runner.timeout = setTimeout(tick, intervalMs);
            return;
        }

        tick();
    }

    private syncVolRandomTimer() {
        this.scheduleRandomRunner(
            this.volRandomRunner,
            this.currentVolLfoType === 'random' && this.volRandomParams.depth > 0.001,
            () => this.volRandomParams.rate,
            (rampSeconds) => {
                const randomVal = 1 - Math.random() * this.volRandomParams.depth;
                this.volLfoGain.gain.rampTo(randomVal, rampSeconds);
            }
        );
    }

    private syncPanRandomTimer() {
        this.scheduleRandomRunner(
            this.panRandomRunner,
            this.currentPanLfoType === 'random' && this.panRandomParams.depth > 0.001,
            () => this.panRandomParams.rate,
            (rampSeconds) => {
                const randomVal = (Math.random() * 2 - 1) * this.panRandomParams.depth;
                this.randomPanSignal.rampTo(randomVal, rampSeconds);
            }
        );
    }

    private syncFilterRandomTimer() {
        this.scheduleRandomRunner(
            this.filterRandomRunner,
            this.currentFilterLfoType === 'random' && this.filterRandomParams.octaves > 0.001,
            () => this.filterRandomParams.rate,
            (rampSeconds) => {
                const randomOctaves = Math.random() * this.filterRandomParams.octaves;
                const randomFreq = Math.min(20000, this.filterRandomParams.minFreq * Math.pow(2, randomOctaves));
                this.autoFilter.filter.frequency.rampTo(randomFreq, rampSeconds);
            }
        );
    }

    private syncDetuneRandomTimer() {
        this.scheduleRandomRunner(
            this.detuneRandomRunner,
            this.currentDetuneLfoType === 'random' && this.detuneRandomParams.depth > 0.001,
            () => this.detuneRandomParams.rate,
            (rampSeconds) => {
                const MAX_RANDOM_DETUNE_CENTS = 100;
                this.currentRandomDetuneOffset = (Math.random() * 2 - 1) * this.detuneRandomParams.depth * MAX_RANDOM_DETUNE_CENTS;
                this.applyEffectiveDetune(rampSeconds);
            }
        );
    }

    private syncRandomLfoTimers() {
        this.syncVolRandomTimer();
        this.syncPanRandomTimer();
        this.syncFilterRandomTimer();
        this.syncDetuneRandomTimer();
    }

    private stopRandomLfos() {
        this.clearRandomRunner(this.volRandomRunner);
        this.clearRandomRunner(this.panRandomRunner);
        this.clearRandomRunner(this.filterRandomRunner);
        this.clearRandomRunner(this.detuneRandomRunner);

        const now = Tone.now();
        if (this.currentVolLfoType === 'random') {
            this.volLfoGain.gain.cancelScheduledValues(now);
            this.volLfoGain.gain.setValueAtTime(1, now);
        }
        if (this.currentPanLfoType === 'random') {
            this.randomPanSignal.cancelScheduledValues(now);
            this.randomPanSignal.setValueAtTime(0, now);
        }
        if (this.currentFilterLfoType === 'random') {
            this.autoFilter.filter.frequency.cancelScheduledValues(now);
            this.autoFilter.filter.frequency.setValueAtTime(this.filterRandomParams.minFreq, now);
        }
        if (this.currentRandomDetuneOffset !== 0) {
            this.currentRandomDetuneOffset = 0;
            this.applyEffectiveDetune(0);
        }
    }

    public setAutoFilter(rate: number, baseFrequency: number, octaves: number, type: LFOModType = 'sine', phaseOffset: number = 0) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const internalLfo = (this.autoFilter as any)._lfo as Tone.LFO | undefined;
        const minFreq = Math.max(10, baseFrequency);
        const effectiveRate = rate > 0 ? rate : 30;

        if (type === 'random') {
            if (this.currentFilterLfoType !== 'random') {
                // Disconnect internal LFO so it doesn't inject a +(min+max)/2 DC frequency offset,
                // and clear Tone.Signal's `overridden` flag (set by connectSignal in AutoFilter's
                // constructor) so direct scheduling isn't forced to 0 Hz (which also throws a
                // RangeError in exponentialRampToValueAtTime -> assertRange([0, 0])).
                internalLfo?.disconnect();
                this.autoFilter.filter.frequency.overridden = false;
                const now = Tone.now();
                this.autoFilter.filter.frequency.cancelScheduledValues(now);
                this.autoFilter.filter.frequency.setValueAtTime(minFreq, now);
                this.currentFilterLfoType = 'random';
            }

            this.filterRandomParams = { rate: effectiveRate, minFreq, octaves };
            if (octaves <= 0.001) {
                this.clearRandomRunner(this.filterRandomRunner);
                this.autoFilter.filter.frequency.rampTo(minFreq, 0.1);
            } else {
                this.syncFilterRandomTimer();
            }
        } else {
            this.clearRandomRunner(this.filterRandomRunner);
            if (this.currentFilterLfoType === 'random') {
                // Reconnecting calls connectSignal, zeroing filter.frequency's intrinsic value cleanly
                internalLfo?.connect(this.autoFilter.filter.frequency);
                this.currentFilterLfoType = 'sine';
            }
            const freq = 1 / effectiveRate;
            this.autoFilter.set({ frequency: freq, baseFrequency: minFreq, octaves: octaves, depth: 1 });
            if (internalLfo) {
                internalLfo.phase = (phaseOffset * 360) % 360;
            }
        }
    }

    public setVolLFO(rate: number, depth: number, type: LFOModType = 'sine', phaseOffset: number = 0) {
        const effectiveRate = rate > 0 ? rate : 30;
        if (type === 'random') {
            if (this.currentVolLfoType !== 'random') {
                // Disconnect sine LFO so it doesn't add +1.0 (+6 dB) on top of random gain ramps
                this.volLfo.disconnect();
                const now = Tone.now();
                this.volLfoGain.gain.cancelScheduledValues(now);
                this.volLfoGain.gain.setValueAtTime(1, now);
                this.currentVolLfoType = 'random';
            }
            this.volRandomParams = { rate: effectiveRate, depth };
            if (depth <= 0.001) {
                this.clearRandomRunner(this.volRandomRunner);
                this.volLfoGain.gain.rampTo(1, 0.1);
            } else {
                this.syncVolRandomTimer();
            }
        } else {
            this.clearRandomRunner(this.volRandomRunner);
            if (this.currentVolLfoType === 'random') {
                // Reconnecting calls connectSignal, zeroing volLfoGain.gain's intrinsic value cleanly
                this.volLfo.connect(this.volLfoGain.gain);
                this.currentVolLfoType = 'sine';
            }
            const freq = 1 / effectiveRate;
            this.volLfo.frequency.rampTo(freq, 0.1);
            this.volLfo.min = 1 - depth;
            this.volLfo.max = 1;
            this.volLfo.phase = (phaseOffset * 360) % 360;
        }
    }

    public setPanLFO(rate: number, depth: number, type: LFOModType = 'sine', phaseOffset: number = 0) {
        const effectiveRate = rate > 0 ? rate : 30;
        if (type === 'random') {
            // Zero sine LFO output while keeping randomPanSignal permanently connected
            this.panLfo.min = 0;
            this.panLfo.max = 0;
            this.currentPanLfoType = 'random';
            this.panRandomParams = { rate: effectiveRate, depth };
            if (depth <= 0.001) {
                this.clearRandomRunner(this.panRandomRunner);
                this.randomPanSignal.rampTo(0, 0.1);
            } else {
                this.syncPanRandomTimer();
            }
        } else {
            this.clearRandomRunner(this.panRandomRunner);
            if (this.currentPanLfoType === 'random') {
                this.randomPanSignal.rampTo(0, 0.1);
                this.currentPanLfoType = 'sine';
            }
            const freq = 1 / effectiveRate;
            this.panLfo.frequency.rampTo(freq, 0.1);
            this.panLfo.min = -depth;
            this.panLfo.max = depth;
            this.panLfo.phase = (phaseOffset * 360) % 360;
        }
    }

    public setDetuneLFO(rate: number, depth: number, type: LFOModType = 'sine', phaseOffset: number = 0) {
        const effectiveRate = rate > 0 ? rate : 30;
        const wanted = depth > 0.001;
        if (type === 'random') {
            // Bypass fixed-frequency Vibrato and smoothly glide synth voice detune (cents) instead
            this.setEffectWanted('vibrato', false);
            this.vibrato?.set({ depth: 0 });
            this.currentDetuneLfoType = 'random';
            this.detuneRandomParams = { rate: effectiveRate, depth };
            if (!wanted) {
                this.clearRandomRunner(this.detuneRandomRunner);
                if (this.currentRandomDetuneOffset !== 0) {
                    this.currentRandomDetuneOffset = 0;
                    this.applyEffectiveDetune(0.1);
                }
            } else {
                this.syncDetuneRandomTimer();
            }
        } else {
            this.clearRandomRunner(this.detuneRandomRunner);
            if (this.currentDetuneLfoType === 'random' || this.currentRandomDetuneOffset !== 0) {
                this.currentDetuneLfoType = 'sine';
                this.currentRandomDetuneOffset = 0;
                this.applyEffectiveDetune(0.1);
            }
            if (!wanted && !this.vibrato) {
                return;
            }
            const vibrato = wanted ? this.ensureVibrato() : this.vibrato!;
            this.setEffectWanted('vibrato', wanted);
            const freq = 1 / effectiveRate;
            // Clamp vibrato frequency to avoid sub-audio artifacts
            const vibratoFreq = Math.max(freq, 0.05);
            vibrato.set({ frequency: vibratoFreq, depth: depth, wet: 1 });
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const internalLfo = (vibrato as any)._lfo;
            if (internalLfo) {
                // Vibrato default phase is -90 so resting position is at the center
                internalLfo.phase = -90 + (phaseOffset * 360);
            }
        }
    }


    private updateSendGains() {
        // First split equal-power between ungranulated and granulator send, so at
        // Granulator = 100% zero ungranulated signal leaks to either dry or reverb.
        const g = Math.max(0, Math.min(1, this.currentGranulatorAmount));
        const r = Math.max(0, Math.min(1, this.currentReverbAmount));

        const gAngle = g * (Math.PI / 2);
        const ungranVal = g >= 0.999 ? 0 : Math.cos(gAngle);
        const granSendVal = g <= 0.001 ? 0 : Math.sin(gAngle);

        const rAngle = r * (Math.PI / 2);
        const dryVal = ungranVal * (r >= 0.999 ? 0 : Math.cos(rAngle));
        const reverbVal = ungranVal * (r <= 0.001 ? 0 : Math.sin(rAngle));

        this.dryGain.gain.rampTo(dryVal, 0.1);
        this.reverbSendGain.gain.rampTo(reverbVal, 0.1);
        this.granulatorSendGain.gain.rampTo(granSendVal, 0.1);
    }

    public setReverb(amount: number) {
        this.currentReverbAmount = amount;
        this.updateSendGains();
    }

    public setGranulatorSend(amount: number) {
        this.currentGranulatorAmount = amount;
        this.updateSendGains();
    }

    public setDelay(amount: number, time: number = 0.25, feedback: number = 0.5) {
        const wanted = amount > 0.001;
        if (!wanted && !this.delay) return;
        const delay = wanted ? this.ensureDelay() : this.delay!;
        this.setEffectWanted('delay', wanted);
        delay.wet.rampTo(amount, 0.1);
        delay.delayTime.rampTo(time, 0.1);
        delay.feedback.rampTo(feedback, 0.1);
    }

    public setChorus(amount: number) {
        const wanted = amount > 0.001;
        if (!wanted && !this.chorus) return;
        const chorus = wanted ? this.ensureChorus() : this.chorus!;
        this.setEffectWanted('chorus', wanted);
        chorus.wet.rampTo(amount, 0.1);
    }

    public setChebyshev(amount: number) {
        const wanted = amount > 0.001;
        if (!wanted && !this.chebyshev) return;
        const chebyshev = wanted ? this.ensureChebyshev() : this.chebyshev!;
        this.setEffectWanted('chebyshev', wanted);
        chebyshev.wet.rampTo(amount, 0.1);
    }

    public setDistortion(amount: number) {
        const clamped = Math.max(0, Math.min(1, amount));
        const wanted = clamped > 0.001;
        if (!wanted && !this.distortion) return;
        const shaper = wanted ? this.ensureDistortion() : this.distortion!;
        this.setEffectWanted('distortion', wanted);
        const k = clamped * 100;
        const deg = Math.PI / 180;
        // Matches Tone.Distortion's curve * 3 (compensated by permanent 1/3 distortionTrim),
        // without Tone.Distortion's hard ±0.001 dead-zone that caused low-volume crossover buzz.
        shaper.setMap((x) => (3 * (3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x)));
    }

    public setPan(pan: number) {
        // Disconnect from channel pan and route to explicit panner
        this.panner.pan.rampTo(pan, 0.1);
        // this.channel.pan.rampTo(pan, 0.1);
    }

    private currentDetune = 0;

    private applyEffectiveDetune(rampTime = 0) {
        const targetCents = this.currentDetune + this.currentRandomDetuneOffset;
        if (this.polySynth) {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const ps = this.polySynth as any;
            if (ps.options) {
                ps.options.detune = targetCents;
            }
            if (ps._dummyVoice?.detune) {
                if (rampTime > 0) ps._dummyVoice.detune.rampTo(targetCents, rampTime);
                else ps._dummyVoice.detune.value = targetCents;
            }
            if (Array.isArray(ps._voices)) {
                for (const v of ps._voices) {
                    if (v?.detune) {
                        if (rampTime > 0) v.detune.rampTo(targetCents, rampTime);
                        else v.detune.value = targetCents;
                    }
                }
            }
        }
        this.metalVoices.forEach(voice => {
            if (rampTime > 0) voice.detune.rampTo(targetCents, rampTime);
            else voice.detune.value = targetCents;
        });
        this.gongVoices.forEach(voice => voice.setDetune(targetCents));
    }

    public setDetune(cents: number, rampTime = 0.05) {
        if (this.currentDetune === cents) return;
        this.currentDetune = cents;
        this.applyEffectiveDetune(rampTime);
    }

    public setEnvelope(envelope: { attack: number, decay: number, sustain: number, release: number }) {
        const envStr = JSON.stringify(envelope);
        if (this.currentEnvelopeStr === envStr) return;

        this.currentEnvelopeStr = envStr;
        if (this.currentSynthVoice === 'metal') {
            // For MetalSynth, keep sustain at 0 so it behaves as a crisp percussive strike that decays to silence
            const metalEnv = { ...envelope, sustain: 0 };
            this.metalVoices.forEach(voice => voice.set({ envelope: metalEnv }));
        } else if (this.currentSynthVoice === 'gong') {
            this.gongVoices.forEach(voice => voice.setEnvelope(envelope));
        } else if ((this.currentSynthVoice === 'tone' || this.currentSynthVoice === 'fm' || this.currentSynthVoice === 'kick') && this.polySynth) {
            this.polySynth.set({ envelope });
        }
        this.noiseEnv?.set(envelope);
    }

    public setSynthConfig(sound: any) {
        if (sound.sourceType === 'noise') return; // Handled dynamically in play()

        const sourceType = sound.sourceType as SoundType;
        const oscType = sound.oscillatorType as OscillatorType || 'sine';
        
        if (sourceType === 'gong') {
            // Clean up metalVoices if switching from metal
            if (this.metalVoices.length > 0) {
                this.metalVoices.forEach(voice => {
                    voice.stopOscillators();
                    voice.disconnect();
                    voice.dispose();
                });
                this.metalVoices = [];
            }

            const mode: GongMode = sound.gongMode === 'brush' ? 'brush' : 'tap';
            const brightness = sound.gongBrightness ?? 0.45;
            const maxChordNotes = Array.isArray(sound.stepConfigs)
                ? sound.stepConfigs.reduce(
                    (max: number, cfg: { activeNotes?: string[] }) => Math.max(max, cfg?.activeNotes?.length ?? 0),
                    1
                )
                : 3;
            const targetVoiceCount = (sound.playMode === 'random' || sound.playMode === 'arp')
                ? 3
                : Math.min(6, Math.max(3, maxChordNotes));

            if (this.currentSynthVoice !== 'gong' || this.gongVoices.length !== targetVoiceCount) {
                this.currentSynthVoice = 'gong';
                this.gongVoices.forEach(v => { v.disconnect(); v.dispose(); });
                this.gongVoices = [];
                this.gongVoiceIdx = 0;

                let env = { attack: 0.03, decay: 2.0, sustain: 0.35, release: 18.0 };
                if (this.currentEnvelopeStr) {
                    try { env = JSON.parse(this.currentEnvelopeStr); } catch { /* ignore */ }
                }
                const effectiveDetune = this.currentDetune + this.currentRandomDetuneOffset;
                for (let i = 0; i < targetVoiceCount; i++) {
                    const voice = new GongVoice(mode, brightness);
                    voice.setEnvelope(env);
                    voice.setDetune(effectiveDetune);
                    voice.connect(this.channel);
                    this.gongVoices.push(voice);
                }
                return true;
            } else {
                this.gongVoices.forEach(voice => voice.setConfig(mode, brightness));
                return false;
            }
        }

        // Clean up gongVoices if switching away from gong
        if (this.gongVoices.length > 0) {
            this.gongVoices.forEach(voice => {
                voice.disconnect();
                voice.dispose();
            });
            this.gongVoices = [];
        }

        if (sourceType === 'metal') {
            const maxChordNotes = Array.isArray(sound.stepConfigs)
                ? sound.stepConfigs.reduce(
                    (max: number, cfg: { activeNotes?: string[] }) => Math.max(max, cfg?.activeNotes?.length ?? 0),
                    1
                )
                : 4;
            const targetVoiceCount = sound.playMode === 'random' ? 1 : Math.min(4, Math.max(1, maxChordNotes));

            let shouldRecreate = false;
            if (this.currentSynthVoice !== 'metal' || this.metalVoices.length !== targetVoiceCount) {
                shouldRecreate = true;
                this.currentSynthVoice = 'metal';
            }

            if (shouldRecreate) {
                this.metalVoices.forEach(voice => {
                    voice.stopOscillators();
                    voice.disconnect();
                    voice.dispose();
                });
                this.metalVoices = [];

                const options: any = {
                    volume: -6,
                    harmonicity: sound.metalHarmonicity ?? 5.1,
                    resonance: sound.metalResonance ?? 4000
                };
                if (this.currentEnvelopeStr) {
                    try {
                        options.envelope = JSON.parse(this.currentEnvelopeStr);
                    } catch {}
                } else {
                    options.envelope = { attack: 0.5, decay: 0.1, sustain: 0, release: 2 };
                }
                // MetalSynth is inherently percussive (decay to zero): clamp sustain to 0
                options.envelope = { ...options.envelope, sustain: 0 };

                const effectiveDetune = this.currentDetune + this.currentRandomDetuneOffset;
                for (let i = 0; i < targetVoiceCount; i++) {
                    const voice = new ContinuousMetalSynth(options);
                    voice.set({ detune: effectiveDetune });
                    voice.connect(this.channel);
                    this.metalVoices.push(voice);
                }
                return true;
            } else {
                this.metalVoices.forEach(voice => {
                    voice.set({
                        harmonicity: sound.metalHarmonicity ?? 5.1,
                        resonance: sound.metalResonance ?? 4000
                    });
                });
                return false;
            }
        }

        // Clean up metalVoices if switching away from metal
        if (this.metalVoices.length > 0) {
            this.metalVoices.forEach(voice => {
                voice.stopOscillators();
                voice.disconnect();
                voice.dispose();
            });
            this.metalVoices = [];
        }

        let shouldRecreate = !this.polySynth;
        if (this.currentSynthVoice !== sourceType) {
            shouldRecreate = true;
            this.currentSynthVoice = sourceType;
        }

        if (sourceType === 'tone' && oscType !== this.currentOscType) {
            shouldRecreate = true;
            this.currentOscType = oscType;
        }

        if (shouldRecreate) {
            if (this.polySynth) {
                this.polySynth.releaseAll();
                this.polySynth.disconnect();
                this.polySynth.dispose();
            }

            // Fat oscillators run 3 oscillators per voice; cap polyphony to avoid oscillator pile-up on long releases.
            const maxPolyphony = (sourceType === 'tone' && oscType.startsWith('fat')) ? 12 : 32;
            let VoiceClass: any = Tone.Synth;
            const options: any = {
                volume: -6,
                maxPolyphony
            };
            
            // Apply current envelope to new synth instantiation
            if (this.currentEnvelopeStr) {
                try {
                    options.envelope = JSON.parse(this.currentEnvelopeStr);
                } catch(e) {}
            } else {
                options.envelope = { attack: 0.5, decay: 0.1, sustain: 1, release: 2 };
            }

            if (sourceType === 'tone') {
                VoiceClass = Tone.Synth;
                options.oscillator = { type: oscType };
            } else if (sourceType === 'fm') {
                VoiceClass = Tone.FMSynth;
                options.harmonicity = sound.fmHarmonicity ?? 1;
                options.modulationIndex = sound.fmModulationIndex ?? 10;
            } else if (sourceType === 'pluck') {
                VoiceClass = Tone.MonoSynth;
                options.oscillator = { type: 'square' };
                // Emulate a plucked string fast decay
                options.envelope = { attack: 0.005, decay: 0.5, sustain: 0.0, release: 0.1 };
                options.filter = { type: 'lowpass', Q: (sound.pluckResonance ?? 0.9) * 10 };
                options.filterEnvelope = {
                    attack: 0.005,
                    decay: (sound.pluckAttackNoise ?? 0.1) * 2, // Map attack noise approx to decay
                    sustain: 0,
                    release: 0.1,
                    baseFrequency: 150,
                    octaves: (sound.pluckDampening ?? 4000) / 1000
                };
            } else if (sourceType === 'kick') {
                VoiceClass = Tone.MembraneSynth;
                options.pitchDecay = sound.kickPitchDecay ?? 0.05;
                options.octaves = sound.kickOctaves ?? 10;
            }

            this.polySynth = new Tone.PolySynth(VoiceClass, options);
            this.polySynth.set({ detune: this.currentDetune + this.currentRandomDetuneOffset });
            this.polySynth.maxPolyphony = maxPolyphony;
            enableVoiceStealing(this.polySynth);
            this.polySynth.connect(this.channel);
            return true;
        } else {
            // Just update parameters without recreating
            const typedSynth = this.polySynth as any;
            if (sourceType === 'fm') {
                typedSynth.set({ 
                    harmonicity: sound.fmHarmonicity ?? 1,
                    modulationIndex: sound.fmModulationIndex ?? 10,
                });
            } else if (sourceType === 'pluck') {
                typedSynth.set({
                    filter: { Q: (sound.pluckResonance ?? 0.9) * 10 },
                    filterEnvelope: {
                        decay: (sound.pluckAttackNoise ?? 0.1) * 2,
                        octaves: (sound.pluckDampening ?? 4000) / 1000
                    }
                });
            } else if (sourceType === 'kick') {
                typedSynth.set({
                    pitchDecay: sound.kickPitchDecay ?? 0.05,
                    octaves: sound.kickOctaves ?? 10
                });
            }
            return false;
        }
    }
}
