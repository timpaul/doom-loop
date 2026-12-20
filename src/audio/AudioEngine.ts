import * as Tone from 'tone';

export type NoiseColor = 'white' | 'pink' | 'brown' | 'blue' | 'purple' | 'green';
export type ToneType = 'Low note' | 'Mid note' | 'High note' | 'Low chord' | 'Mid chord' | 'High chord';
export type SoundType = 'noise' | 'tone' | 'fm' | 'metal' | 'pluck' | 'kick';
export type LFOModType = 'sine' | 'random';
export type OscillatorType = 'sine' | 'square' | 'triangle' | 'sawtooth' | 'fatsine' | 'fatsquare' | 'fattriangle' | 'fatsawtooth' | 'pulse' | 'pwm';

// Effects that are transparent when their amount is 0, and so can be removed from the
// signal chain to save CPU. (Distortion is excluded: Tone's curve at amount 0 still
// attenuates the signal, so bypassing it would change the level of existing tracks.)
type BypassableEffect = 'chorus' | 'chebyshev' | 'delay' | 'vibrato';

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

export class AudioEngine {
    public channel: Tone.Channel;

    // Generators (lazily instantiated on demand so unused synth/noise nodes cost zero CPU/RAM)
    private noise: Tone.Noise | null = null;
    private noiseFilter: Tone.Filter | null = null; // For custom noise colors
    private noiseEnv: Tone.AmplitudeEnvelope | null = null;
    private polySynth: Tone.PolySynth | null = null;
    private metalVoices: ContinuousMetalSynth[] = [];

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
    private distortion: Tone.Distortion;
    private chebyshev: Tone.Chebyshev | null = null;

    private currentSource: SoundType | null = null;
    private currentSynthVoice: SoundType | null = null;
    private currentOscType: OscillatorType = 'sine';
    private isContinuous = false;
    private stepChance = 1;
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
        this.distortion = new Tone.Distortion(0);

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
            slot(this.distortion, null),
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
            this.noise = new Tone.Noise("brown");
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
        this.distortion.dispose();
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
                                noiseEnv.triggerAttackRelease(playDuration, time);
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
                                noiseEnv.triggerAttackRelease(playDuration, time);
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
                                        this.metalVoices[0].triggerAttackRelease(randomNote, playDuration, time);
                                    }
                                } else if (playMode === 'arp') {
                                    if (this.passesStepChance()) {
                                        const note = event.notes[0];
                                        notesPlaying = [note];
                                        const voice = this.metalVoices[metalVoiceIdx % this.metalVoices.length];
                                        metalVoiceIdx = (metalVoiceIdx + 1) % this.metalVoices.length;
                                        voice.triggerAttackRelease(note, playDuration, time);
                                    }
                                } else {
                                    const chosenNotes = this.filterNotesByChance(event.notes);
                                    notesPlaying = chosenNotes;
                                    chosenNotes.slice(0, this.metalVoices.length).forEach((note: string, i: number) => {
                                        this.metalVoices[i].triggerAttackRelease(note, playDuration, time);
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
                                        this.metalVoices[0].triggerAttackRelease(randomNote, playDuration, time);
                                    }
                                } else if (playMode === 'arp') {
                                    if (this.passesStepChance()) {
                                        const note = event.notes[0];
                                        notesPlaying = [note];
                                        const voice = this.metalVoices[metalVoiceIdx % this.metalVoices.length];
                                        metalVoiceIdx = (metalVoiceIdx + 1) % this.metalVoices.length;
                                        voice.triggerAttackRelease(note, playDuration, time);
                                    }
                                } else {
                                    const chosenNotes = this.filterNotesByChance(event.notes);
                                    notesPlaying = chosenNotes;
                                    chosenNotes.slice(0, this.metalVoices.length).forEach((note: string, i: number) => {
                                        this.metalVoices[i].triggerAttackRelease(note, playDuration, time);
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
                                        this.polySynth?.triggerAttackRelease([randomNote], playDuration, time);
                                    }
                                } else {
                                    const chosenNotes = this.filterNotesByChance(event.notes);
                                    if (chosenNotes.length > 0) {
                                        notesPlaying = chosenNotes;
                                        this.polySynth?.triggerAttackRelease(chosenNotes, playDuration, time);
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
                                        this.polySynth?.triggerAttackRelease([randomNote], playDuration, time);
                                    }
                                } else {
                                    const chosenNotes = this.filterNotesByChance(event.notes);
                                    if (chosenNotes.length > 0) {
                                        notesPlaying = chosenNotes;
                                        this.polySynth?.triggerAttackRelease(chosenNotes, playDuration, time);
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
            } else if (this.currentSource !== null) {
                this.polySynth?.releaseAll();
            }
            this.isContinuous = false;
        }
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
        this.distortion.distortion = amount;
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
        } else if ((this.currentSynthVoice === 'tone' || this.currentSynthVoice === 'fm' || this.currentSynthVoice === 'kick') && this.polySynth) {
            this.polySynth.set({ envelope });
        }
        this.noiseEnv?.set(envelope);
    }

    public setSynthConfig(sound: any) {
        if (sound.sourceType === 'noise') return; // Handled dynamically in play()

        const sourceType = sound.sourceType as SoundType;
        const oscType = sound.oscillatorType as OscillatorType || 'sine';
        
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
