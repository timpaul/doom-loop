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
    node: Tone.ToneAudioNode;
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

    // Generators
    private noise: Tone.Noise;
    private noiseFilter: Tone.Filter; // For custom noise colors
    private noiseEnv: Tone.AmplitudeEnvelope;
    private polySynth: Tone.PolySynth;
    private metalVoices: ContinuousMetalSynth[] = [];

    // Effects
    private filter: Tone.Filter;
    private autoFilter: Tone.AutoFilter;
    private volLfoGain: Tone.Gain;
    private volLfo: Tone.LFO;
    private panner: Tone.Panner;
    private panLfo: Tone.LFO;

    // Random modulation via sample-and-hold (setInterval generates fresh random values)
    private randomVolSignal: Tone.Signal<'number'>;
    private randomPanSignal: Tone.Signal<'number'>;
    private randomFilterSignal: Tone.Signal<'number'>;
    // Random intervals
    private randomVolInterval: ReturnType<typeof setInterval> | null = null;
    private randomPanInterval: ReturnType<typeof setInterval> | null = null;
    private randomFilterInterval: ReturnType<typeof setInterval> | null = null;
    private randomDetuneInterval: ReturnType<typeof setInterval> | null = null;

    // Detune LFO via Vibrato effect
    private vibrato: Tone.Vibrato;

    // Track current LFO types to know when to re-route
    private currentVolLfoType: LFOModType = 'sine';
    private currentPanLfoType: LFOModType = 'sine';
    private currentFilterLfoType: LFOModType = 'sine';

    private dryGain: Tone.Gain;
    private reverbSendGain: Tone.Gain;
    private granulatorSendGain: Tone.Gain;
    private currentReverbAmount = 0;
    private currentGranulatorAmount = 0;
    private delay: Tone.FeedbackDelay;
    private chorus: Tone.Chorus;
    private distortion: Tone.Distortion;
    private chebyshev: Tone.Chebyshev;

    private currentSource: SoundType | null = null;
    private currentSynthVoice: SoundType = 'tone';
    private currentOscType: OscillatorType = 'sine';
    private isContinuous = false;
    private sequencePart: Tone.Part | null = null;
    private sequenceEventId: number | null = null;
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
        this.filter = new Tone.Filter({ type: 'lowpass', frequency: 20000 }); // open by default so AutoFilter works
        this.autoFilter = new Tone.AutoFilter({ frequency: 1, depth: 1, baseFrequency: 100, octaves: 4, type: 'sine' }).start();
        this.autoFilter.filter.set({ type: 'lowpass' });

        this.volLfoGain = new Tone.Gain(0); // Intrinsic gain 0, fully driven by LFO
        this.volLfo = new Tone.LFO({ frequency: 1, min: 1, max: 1 }).start();
        this.volLfo.connect(this.volLfoGain.gain);

        this.panLfo = new Tone.LFO({ frequency: 1, min: 0, max: 0 }).start();

        // Detune LFO via Vibrato (inserted in chain before channel)
        this.vibrato = new Tone.Vibrato({ frequency: 1, depth: 0, wet: 1 });

        // Random modulation signals (targets for sample-and-hold)
        this.randomVolSignal = new Tone.Signal(0);
        this.randomPanSignal = new Tone.Signal(0);
        this.randomFilterSignal = new Tone.Signal(0);

        this.dryGain = new Tone.Gain(1);
        this.reverbSendGain = new Tone.Gain(0);
        this.granulatorSendGain = new Tone.Gain(0);
        this.delay = new Tone.FeedbackDelay({ delayTime: "8n", feedback: 0.5, wet: 0, maxDelay: 5 });
        this.chorus = new Tone.Chorus({ frequency: 1.5, delayTime: 3.5, depth: 0.7, wet: 0 });
        this.distortion = new Tone.Distortion(0);
        this.chebyshev = new Tone.Chebyshev({ order: 50, wet: 0 });

        // Channel alternatives for Volume and Pan
        this.channel = new Tone.Channel({ volume: 0, pan: 0 }); // Keeping just for routing volume currently, could be simplified to Gain

        // Dedicated Panner at the end of the chain
        this.panner = new Tone.Panner(0);
        this.panLfo.connect(this.panner.pan);

        // Chain effects - note the panner is LAST before output.
        // Only always-on stages are connected here; bypassable effects (all at 0 by
        // default) are wired in on demand by setEffectWanted().
        const slot = (node: Tone.ToneAudioNode, bypassable: BypassableEffect | null): EffectSlot =>
            ({ node, bypassable, wanted: false, wired: bypassable === null, bypassTimer: null });
        this.effectSlots = [
            slot(this.volLfoGain, null),
            slot(this.chorus, 'chorus'),
            slot(this.chebyshev, 'chebyshev'),
            slot(this.distortion, null),
            slot(this.delay, 'delay'),
            slot(this.vibrato, 'vibrato'),
            slot(this.panner, null),
        ];
        this.channel.chain(this.filter, this.autoFilter, this.volLfoGain);
        this.panner.connect(this.dryGain);
        this.dryGain.connect(outputDestination);
        this.panner.connect(this.reverbSendGain);
        if (reverbDestination) {
            this.reverbSendGain.connect(reverbDestination);
        }
        this.panner.connect(this.granulatorSendGain);
        if (granulatorDestination) {
            this.granulatorSendGain.connect(granulatorDestination);
        }
        this.rebuildEffectChain();

        // Setup Noise
        this.noiseFilter = new Tone.Filter({ type: 'allpass' });
        this.noiseEnv = new Tone.AmplitudeEnvelope({
            attack: 0.5,
            decay: 0.1,
            sustain: 1.0,
            release: 2.0
        });
        this.noise = new Tone.Noise("brown");
        // Route noise through filter, then envelope, then main channel
        this.noise.chain(this.noiseFilter, this.noiseEnv, this.channel);

        // Setup Synth
        this.polySynth = new Tone.PolySynth(Tone.Synth, {
            oscillator: { type: 'sine' },
            envelope: { attack: 0.5, decay: 0.1, sustain: 1, release: 2 },
            volume: -6
        });
        this.polySynth.maxPolyphony = 32;
        enableVoiceStealing(this.polySynth);
        this.polySynth.connect(this.channel);
    }

    private rebuildEffectChain() {
        if (this.isDisposed) return;

        // Disconnect outputs of all slots except panner (panner remains connected to outputDestination)
        for (let i = 0; i < this.effectSlots.length - 1; i++) {
            try {
                this.effectSlots[i].node.disconnect();
            } catch {
                // Ignore if not connected
            }
        }

        // Connect active slots in order
        const activeSlots = this.effectSlots.filter(s => s.wired);
        for (let i = 0; i < activeSlots.length - 1; i++) {
            activeSlots[i].node.connect(activeSlots[i + 1].node);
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

    public static sharedReverbBuffer: AudioBuffer | null = null;
    private static sharedReverbPromise: Promise<AudioBuffer | null> | null = null;

    public static async warmSharedReverb(): Promise<AudioBuffer | null> {
        if (AudioEngine.sharedReverbBuffer) return AudioEngine.sharedReverbBuffer;
        if (!AudioEngine.sharedReverbPromise) {
            AudioEngine.sharedReverbPromise = (async () => {
                try {
                    const tempReverb = new Tone.Reverb({ decay: 4, wet: 1 });
                    await tempReverb.ready;
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                    const buf = (tempReverb as any)._convolver?.buffer as AudioBuffer | undefined;
                    tempReverb.dispose();
                    if (buf) {
                        AudioEngine.sharedReverbBuffer = buf;
                    }
                    return AudioEngine.sharedReverbBuffer;
                } catch {
                    return null;
                }
            })();
        }
        return AudioEngine.sharedReverbPromise;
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
        this.noise.dispose();
        this.noiseFilter.dispose();
        this.noiseEnv.dispose();
        this.polySynth.dispose();
        this.metalVoices.forEach(voice => {
            voice.stopOscillators();
            voice.disconnect();
            voice.dispose();
        });
        this.metalVoices = [];
        this.filter.dispose();
        this.autoFilter.dispose();
        this.volLfoGain.dispose();
        this.volLfo.dispose();
        this.panLfo.dispose();
        this.vibrato.dispose();
        this.randomVolSignal.dispose();
        this.randomPanSignal.dispose();
        this.randomFilterSignal.dispose();
        if (this.randomVolInterval) clearInterval(this.randomVolInterval);
        if (this.randomPanInterval) clearInterval(this.randomPanInterval);
        if (this.randomFilterInterval) clearInterval(this.randomFilterInterval);
        if (this.randomDetuneInterval) clearInterval(this.randomDetuneInterval);

        if (this.sequencePart) {
            this.sequencePart.dispose();
            this.sequencePart = null;
        }
        if (this.sequenceEventId !== null) {
            Tone.Transport.clear(this.sequenceEventId);
            this.sequenceEventId = null;
        }
        this.onSequenceEnd = null;
        this.clearStepTimers();
        this.onStep?.(null, []);
        this.onStep = null;

        this.dryGain.dispose();
        this.reverbSendGain.dispose();
        this.granulatorSendGain.dispose();
        this.delay.dispose();
        this.chorus.dispose();
        this.distortion.dispose();
        this.chebyshev.dispose();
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
            const { color, events, loopLength, noteLengthRatio = 1.0, isContinuous = false, slack = 0, envelope } = value as { color: NoiseColor, events?: Array<{ time: number, notes: string[], duration: number, stepIndex?: number }>, loopLength?: number, noteLengthRatio?: number, isContinuous?: boolean, slack?: number, envelope: { attack: number, decay: number, sustain: number, release: number } };
            this.isContinuous = isContinuous;

            // Native Tone.js noise types
            if (color === 'white' || color === 'pink' || color === 'brown') {
                this.noise.type = color;
                this.noiseFilter.type = 'allpass'; // No filtering needed
            } else {
                // Approximate custom colors
                this.noise.type = 'white';
                if (color === 'blue') {
                    this.noiseFilter.set({ type: 'highpass', frequency: 1000, rolloff: -12 });
                } else if (color === 'purple') {
                    this.noiseFilter.set({ type: 'highpass', frequency: 2000, rolloff: -24 });
                } else if (color === 'green') {
                    this.noiseFilter.set({ type: 'bandpass', frequency: 500, Q: 2 });
                }
            }
            this.noiseEnv.set(envelope);
            this.noise.start();

            if (events && events.length > 0 && loopLength !== undefined) {
                if (isContinuous) {
                    this.noiseEnv.triggerAttack();
                } else {
                    if (slack > 0) {
                        let stepIndex = 0;
                        const scheduleNextStep = (time: number) => {
                            if (!events || events.length === 0) return;
                            const event = events[stepIndex];
                            
                            if (typeof event.stepIndex === 'number') {
                                this.scheduleStepNotification(event.stepIndex, [], time);
                            }

                            if (event.notes && event.notes.length > 0) {
                                const playDuration = Math.max(0.01, event.duration * noteLengthRatio);
                                this.noiseEnv.triggerAttackRelease(playDuration, time);
                            }
                            
                            const randomFactor = Math.pow(2, (Math.random() * 2 - 1) * slack);
                            const nextDuration = event.duration * randomFactor;
                            const isLastStep = stepIndex === events.length - 1;
                            stepIndex = (stepIndex + 1) % events.length;

                            if (isLastStep) {
                                Tone.Transport.scheduleOnce(() => {
                                    setTimeout(() => {
                                        this.onSequenceEnd?.();
                                    }, 0);
                                }, "+" + nextDuration);
                            }
                            this.sequenceEventId = Tone.Transport.scheduleOnce(scheduleNextStep, "+" + nextDuration);
                        };

                        if (Tone.Transport.state !== 'started') Tone.Transport.start();
                        this.sequenceEventId = Tone.Transport.scheduleOnce(scheduleNextStep, "+" + 0.05);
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
                                setTimeout(() => {
                                    this.onSequenceEnd?.();
                                }, 0);
                                return;
                            }
                            if (typeof event.stepIndex === 'number') {
                                this.scheduleStepNotification(event.stepIndex, [], time);
                            }
                            if (event.notes && event.notes.length > 0) {
                                const playDuration = Math.max(0.01, event.duration * noteLengthRatio);
                                this.noiseEnv.triggerAttackRelease(playDuration, time);
                            }
                        }, partEvents);

                        this.sequencePart.loop = true;
                        this.sequencePart.loopEnd = loopLength;

                        const isTransportRunning = Tone.Transport.state === 'started';
                        const startTime = (isTransportRunning && Tone.Transport.seconds >= 0.05) ? Tone.Transport.seconds + 0.05 : 0;
                        this.sequencePart.start(startTime);

                        if (!isTransportRunning) {
                            Tone.Transport.start();
                        }
                    }
                }
            } else {
                this.noiseEnv.triggerAttack();
            }
        } else if (sourceType === 'metal') {
            // Expecting value to be: { events: [...], loopLength: number, playMode: string, noteLengthRatio: number, isContinuous: boolean, envelope: { ... } }
            const { events, loopLength, playMode, noteLengthRatio = 1.0, isContinuous = false, slack = 0, envelope } = value as { events: Array<{ time: number, notes: string[], duration: number, stepIndex?: number }>, loopLength: number, playMode: 'chord' | 'random', noteLengthRatio?: number, isContinuous?: boolean, slack?: number, envelope: { attack: number, decay: number, sustain: number, release: number } };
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
                        const scheduleNextStep = (time: number) => {
                            if (!events || events.length === 0 || this.metalVoices.length === 0) return;
                            const event = events[stepIndex];
                            
                            let notesPlaying: string[] = [];
                            if (event.notes && event.notes.length > 0) {
                                const playDuration = Math.max(0.01, event.duration * noteLengthRatio);
                                if (playMode === 'random') {
                                    const randomNote = event.notes[Math.floor(Math.random() * event.notes.length)];
                                    notesPlaying = [randomNote.replace(/[0-9]/g, '')];
                                    this.metalVoices[0].triggerAttackRelease(randomNote, playDuration, time);
                                } else {
                                    notesPlaying = event.notes.map((n: string) => n.replace(/[0-9]/g, ''));
                                    event.notes.slice(0, this.metalVoices.length).forEach((note: string, i: number) => {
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
                                Tone.Transport.scheduleOnce(() => {
                                    setTimeout(() => {
                                        this.onSequenceEnd?.();
                                    }, 0);
                                }, "+" + nextDuration);
                            }
                            this.sequenceEventId = Tone.Transport.scheduleOnce(scheduleNextStep, "+" + nextDuration);
                        };

                        if (Tone.Transport.state !== 'started') Tone.Transport.start();
                        this.sequenceEventId = Tone.Transport.scheduleOnce(scheduleNextStep, "+" + 0.05);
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
                                setTimeout(() => {
                                    this.onSequenceEnd?.();
                                }, 0);
                                return;
                            }
                            let notesPlaying: string[] = [];
                            if (event.notes && event.notes.length > 0 && this.metalVoices.length > 0) {
                                const playDuration = Math.max(0.01, event.duration * noteLengthRatio);
                                if (playMode === 'random') {
                                    const randomNote = event.notes[Math.floor(Math.random() * event.notes.length)];
                                    notesPlaying = [randomNote.replace(/[0-9]/g, '')];
                                    this.metalVoices[0].triggerAttackRelease(randomNote, playDuration, time);
                                } else {
                                    notesPlaying = event.notes.map((n: string) => n.replace(/[0-9]/g, ''));
                                    event.notes.slice(0, this.metalVoices.length).forEach((note: string, i: number) => {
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

                        const isTransportRunning = Tone.Transport.state === 'started';
                        const startTime = (isTransportRunning && Tone.Transport.seconds >= 0.05) ? Tone.Transport.seconds + 0.05 : 0;
                        this.sequencePart.start(startTime);

                        if (!isTransportRunning) {
                            Tone.Transport.start();
                        }
                    }
                }
            }
        } else if (sourceType === 'tone' || sourceType === 'fm' || sourceType === 'pluck' || sourceType === 'kick') {
            // Expecting value to be: { events: [...], loopLength: number, playMode: string, noteLengthRatio: number, isContinuous: boolean, envelope: { ... } }
            const { events, loopLength, playMode, noteLengthRatio = 1.0, isContinuous = false, slack = 0, envelope } = value as { events: Array<{ time: number, notes: string[], duration: number, stepIndex?: number }>, loopLength: number, playMode: 'chord' | 'random', noteLengthRatio?: number, isContinuous?: boolean, slack?: number, envelope: { attack: number, decay: number, sustain: number, release: number } };
            this.isContinuous = isContinuous;

            // Apply envelope to synthesizer
            this.setEnvelope(envelope);

            if (events.length > 0) {
                if (isContinuous) {
                    if (playMode === 'random' && events[0].notes.length > 0) {
                        const randomNote = events[0].notes[Math.floor(Math.random() * events[0].notes.length)];
                        this.polySynth.triggerAttack([randomNote], Tone.now());
                    } else if (events[0].notes.length > 0) {
                        this.polySynth.triggerAttack(events[0].notes, Tone.now());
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
                                    const randomNote = event.notes[Math.floor(Math.random() * event.notes.length)];
                                    notesPlaying = [randomNote.replace(/[0-9]/g, '')];
                                    this.polySynth.triggerAttackRelease([randomNote], playDuration, time);
                                } else {
                                    notesPlaying = event.notes.map((n: string) => n.replace(/[0-9]/g, ''));
                                    this.polySynth.triggerAttackRelease(event.notes, playDuration, time);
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
                                Tone.Transport.scheduleOnce(() => {
                                    setTimeout(() => {
                                        this.onSequenceEnd?.();
                                    }, 0);
                                }, "+" + nextDuration);
                            }
                            this.sequenceEventId = Tone.Transport.scheduleOnce(scheduleNextStep, "+" + nextDuration);
                        };

                        if (Tone.Transport.state !== 'started') Tone.Transport.start();
                        this.sequenceEventId = Tone.Transport.scheduleOnce(scheduleNextStep, "+" + 0.05);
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
                                setTimeout(() => {
                                    this.onSequenceEnd?.();
                                }, 0);
                                return;
                            }
                            let notesPlaying: string[] = [];
                            if (event.notes && event.notes.length > 0) {
                                const playDuration = Math.max(0.01, event.duration * noteLengthRatio);
                                if (playMode === 'random') {
                                    const randomNote = event.notes[Math.floor(Math.random() * event.notes.length)];
                                    notesPlaying = [randomNote.replace(/[0-9]/g, '')];
                                    this.polySynth.triggerAttackRelease([randomNote], playDuration, time);
                                } else {
                                    notesPlaying = event.notes.map((n: string) => n.replace(/[0-9]/g, ''));
                                    this.polySynth.triggerAttackRelease(event.notes, playDuration, time);
                                }
                            }
                            if (typeof event.stepIndex === 'number') {
                                this.scheduleStepNotification(event.stepIndex, notesPlaying, time);
                            }
                        }, partEvents);

                        this.sequencePart.loop = true;
                        this.sequencePart.loopEnd = loopLength;

                        const isTransportRunning = Tone.Transport.state === 'started';
                        const startTime = (isTransportRunning && Tone.Transport.seconds >= 0.05) ? Tone.Transport.seconds + 0.05 : 0;
                        this.sequencePart.start(startTime);

                        if (!isTransportRunning) {
                            Tone.Transport.start();
                        }
                    }
                }
            }
        }
    }

    private scheduleStepNotification(stepIndex: number, playingNotes: string[], time: number) {
        if (!this.onStep) return;
        const currentToken = this.playToken;
        const delayMs = Math.max(0, (time - Tone.context.currentTime) * 1000);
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

    private clearStepTimers() {
        this.stepTimers.forEach(t => clearTimeout(t));
        this.stepTimers.clear();
        this.currentPlayingStep = null;
        this.currentPlayingNotes = [];
    }

    public stopSequence() {
        this.playToken++;
        if (this.sequencePart) {
            this.sequencePart.stop();
            this.sequencePart.dispose();
            this.sequencePart = null;
        }
        if (this.sequenceEventId !== null) {
            Tone.Transport.clear(this.sequenceEventId);
            this.sequenceEventId = null;
        }
        this.onSequenceEnd = null;
        this.clearStepTimers();
        this.onStep?.(null, []);

        if (this.currentSource === 'noise') {
            this.noiseEnv.triggerRelease();
        } else if (this.isContinuous) {
            if (this.currentSource === 'metal') {
                this.metalVoices.forEach(voice => voice.stopOscillators());
            } else if (this.currentSource !== null) {
                this.polySynth.releaseAll();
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
            Tone.Transport.clear(this.sequenceEventId);
            this.sequenceEventId = null;
        }
        this.onSequenceEnd = null;
        this.clearStepTimers();
        this.onStep?.(null, []);

        if (this.currentSource === 'noise') {
            this.noiseEnv.triggerRelease();
            // We should ideally wait for the release to finish before stopping the noise oscillator
            // but for simplicity we'll just stop it immediately or leave it running (it's gated by the envelope anyway)
            const releaseTime = Tone.Time(this.noiseEnv.get().release).toSeconds();
            setTimeout(() => {
                if (this.currentSource !== 'noise') this.noise.stop();
            }, releaseTime * 1000);
        } else if (this.currentSource === 'metal') {
            this.metalVoices.forEach(voice => voice.stopOscillators());
        } else if (this.currentSource !== null) {
            this.polySynth.releaseAll();
        }
        this.currentSource = null;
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

    public setFilter(frequency: number, q: number = 1) {
        // Only apply if user changes it to something audible, else let it pass
        if (frequency < 18000) {
            this.filter.set({ frequency, Q: q, type: 'bandpass' });
        } else {
            this.filter.set({ frequency: 20000, type: 'lowpass' });
        }
    }

    public setAutoFilter(rate: number, baseFrequency: number, octaves: number, type: LFOModType = 'sine', phaseOffset: number = 0) {
        if (type === 'random') {
            // Mute the internal sine LFO of the AutoFilter and sweep its base frequency manually
            this.autoFilter.set({ depth: 0 });
            
            if (this.currentFilterLfoType !== 'random') {
                this.randomFilterSignal.disconnect();
                this.currentFilterLfoType = 'random';
            }
            
            // Schedule random value changes
            const minFreq = Math.max(10, baseFrequency);
            const intervalMs = Math.max(100, (rate / 4) * 1000); // pick new values several times per cycle
            const rampTime = intervalMs / 1000 * 0.8; // smooth ramp
            if (this.randomFilterInterval) clearInterval(this.randomFilterInterval);
            this.randomFilterInterval = setInterval(() => {
                // Logarithmic frequency sweep up to the specified octaves
                const randomOctaves = Math.random() * octaves;
                // Make it oscillate somewhat symmetrically around the octave center or bottom up?
                // Standard LFOs usually oscillate symmetrically so we can map Math.random() 
                // between -octaves/2 and +octaves/2, but AutoFilter only sweeps upwards natively.
                // We'll mimic Tone.AutoFilter which natively sweeps upwards from baseFrequency.
                const randomFreq = Math.min(20000, minFreq * Math.pow(2, randomOctaves));
                this.autoFilter.filter.frequency.rampTo(randomFreq, rampTime);
            }, intervalMs);
        } else {
            // Sine mode: use built-in autoFilter
            if (this.currentFilterLfoType === 'random') {
                this.randomFilterSignal.disconnect();
                this.randomFilterSignal.value = 0;
                this.currentFilterLfoType = 'sine';
            }
            if (this.randomFilterInterval) { clearInterval(this.randomFilterInterval); this.randomFilterInterval = null; }
            this.autoFilter.set({ depth: 1 });
            const freq = rate > 0 ? 1 / rate : 0.1;
            this.autoFilter.set({ frequency: freq, baseFrequency: baseFrequency, octaves: octaves, depth: 1 });
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const internalLfo = (this.autoFilter as any)._lfo;
            if (internalLfo) {
                internalLfo.phase = (phaseOffset * 360) % 360;
            }
        }
    }

    public setVolLFO(rate: number, depth: number, type: LFOModType = 'sine', phaseOffset: number = 0) {
        if (type === 'random') {
            // Sine LFO becomes unity passthrough
            this.volLfo.min = 1;
            this.volLfo.max = 1;
            // Connect random signal to volume gain if not already
            if (this.currentVolLfoType !== 'random') {
                this.randomVolSignal.connect(this.volLfoGain.gain);
                this.currentVolLfoType = 'random';
            }
            // Schedule random value changes
            const intervalMs = Math.max(100, (rate / 4) * 1000);
            const rampTime = intervalMs / 1000 * 0.8;
            if (this.randomVolInterval) clearInterval(this.randomVolInterval);
            this.randomVolInterval = setInterval(() => {
                // Volume: random between (1-depth) and 1
                const randomVal = 1 - (Math.random() * depth * 0.8);
                this.randomVolSignal.rampTo(randomVal, rampTime);
            }, intervalMs);
        } else {
            // Sine mode
            if (this.currentVolLfoType === 'random') {
                this.randomVolSignal.disconnect();
                this.randomVolSignal.value = 0;
                this.currentVolLfoType = 'sine';
            }
            if (this.randomVolInterval) { clearInterval(this.randomVolInterval); this.randomVolInterval = null; }
            const freq = rate > 0 ? 1 / rate : 0.1;
            this.volLfo.frequency.rampTo(freq, 0.1);
            this.volLfo.min = 1 - depth;
            this.volLfo.max = 1;
            this.volLfo.phase = (phaseOffset * 360) % 360;
        }
    }

    public setPanLFO(rate: number, depth: number, type: LFOModType = 'sine', phaseOffset: number = 0) {
        if (type === 'random') {
            // Sine becomes zero
            this.panLfo.min = 0;
            this.panLfo.max = 0;
            if (this.currentPanLfoType !== 'random') {
                this.randomPanSignal.connect(this.panner.pan);
                this.currentPanLfoType = 'random';
            }
            const intervalMs = Math.max(100, (rate / 4) * 1000);
            const rampTime = intervalMs / 1000 * 0.8;
            if (this.randomPanInterval) clearInterval(this.randomPanInterval);
            this.randomPanInterval = setInterval(() => {
                const randomVal = (Math.random() * 2 - 1) * depth;
                this.randomPanSignal.rampTo(randomVal, rampTime);
            }, intervalMs);
        } else {
            if (this.currentPanLfoType === 'random') {
                this.randomPanSignal.disconnect();
                this.randomPanSignal.value = 0;
                this.currentPanLfoType = 'sine';
            }
            if (this.randomPanInterval) { clearInterval(this.randomPanInterval); this.randomPanInterval = null; }
            const freq = rate > 0 ? 1 / rate : 0.1;
            this.panLfo.frequency.rampTo(freq, 0.1);
            this.panLfo.min = -depth;
            this.panLfo.max = depth;
            this.panLfo.phase = (phaseOffset * 360) % 360;
        }
    }

    public setDetuneLFO(rate: number, depth: number, type: LFOModType = 'sine', phaseOffset: number = 0) {
        const wanted = depth > 0.001;
        this.setEffectWanted('vibrato', wanted);
        if (type === 'random') {
            // Random vibrato: set vibrato to a moderate fixed frequency
            // and periodically update depth with random values
            this.vibrato.set({ frequency: 4, depth: 0, wet: 1 });
            const intervalMs = Math.max(100, (rate / 4) * 1000);
            if (this.randomDetuneInterval) clearInterval(this.randomDetuneInterval);
            if (wanted) {
                this.randomDetuneInterval = setInterval(() => {
                    const randomDepth = Math.random() * Math.min(depth, 0.8);
                    this.vibrato.set({ depth: randomDepth });
                }, intervalMs);
            } else {
                this.randomDetuneInterval = null;
            }
        } else {
            if (this.randomDetuneInterval) { clearInterval(this.randomDetuneInterval); this.randomDetuneInterval = null; }
            const freq = rate > 0 ? 1 / rate : 0.1;
            // Clamp vibrato frequency to avoid sub-audio artifacts
            const vibratoFreq = Math.max(freq, 0.05);
            this.vibrato.set({ frequency: vibratoFreq, depth: depth, wet: 1 });
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const internalLfo = (this.vibrato as any)._lfo;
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
        this.setEffectWanted('delay', amount > 0.001);
        this.delay.wet.rampTo(amount, 0.1);
        this.delay.delayTime.rampTo(time, 0.1);
        this.delay.feedback.rampTo(feedback, 0.1);
    }

    public setChorus(amount: number) {
        this.setEffectWanted('chorus', amount > 0.001);
        this.chorus.wet.rampTo(amount, 0.1);
    }

    public setChebyshev(amount: number) {
        this.setEffectWanted('chebyshev', amount > 0.001);
        this.chebyshev.wet.rampTo(amount, 0.1);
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

    public setDetune(cents: number) {
        this.currentDetune = cents;
        if (this.polySynth) {
            this.polySynth.set({ detune: cents });
        }
        this.metalVoices.forEach(voice => voice.set({ detune: cents }));
    }

    public setEnvelope(envelope: { attack: number, decay: number, sustain: number, release: number }) {
        const envStr = JSON.stringify(envelope);
        if (this.currentEnvelopeStr === envStr) return;

        this.currentEnvelopeStr = envStr;
        if (this.currentSynthVoice === 'metal') {
            // For MetalSynth, keep sustain at 0 so it behaves as a crisp percussive strike that decays to silence
            const metalEnv = { ...envelope, sustain: 0 };
            this.metalVoices.forEach(voice => voice.set({ envelope: metalEnv }));
        } else if (this.currentSynthVoice === 'tone' || this.currentSynthVoice === 'fm') {
            this.polySynth.set({ envelope });
        }
        this.noiseEnv.set(envelope);
    }

    public setSynthConfig(sound: any) {
        if (sound.sourceType === 'noise') return; // Handled dynamically in play()

        const sourceType = sound.sourceType as SoundType;
        const oscType = sound.oscillatorType as OscillatorType || 'sine';
        
        if (sourceType === 'metal') {
            let shouldRecreate = false;
            if (this.currentSynthVoice !== 'metal' || this.metalVoices.length === 0) {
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

                const METAL_VOICE_COUNT = 4;
                for (let i = 0; i < METAL_VOICE_COUNT; i++) {
                    const voice = new ContinuousMetalSynth(options);
                    voice.set({ detune: this.currentDetune });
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

        let shouldRecreate = false;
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

            let VoiceClass: any = Tone.Synth;
            const options: any = {
                volume: -6,
                maxPolyphony: 32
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
            this.polySynth.set({ detune: this.currentDetune });
            this.polySynth.maxPolyphony = 32;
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
