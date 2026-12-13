import * as Tone from 'tone';

const PROCESSOR_NAME = 'doom-loop-granulator-v5';
const HANN_TABLE_SIZE = 1024;
const SHARED_HANN_TABLE = new Float32Array(HANN_TABLE_SIZE + 1);
for (let i = 0; i <= HANN_TABLE_SIZE; i++) {
    SHARED_HANN_TABLE[i] = 0.5 * (1.0 - Math.cos((6.283185307179586 * i) / HANN_TABLE_SIZE));
}

export interface GranulateParams {
    grainSize: number;
    density: number;
    spray: number;
    pitch: number;
    shimmer?: number;
    reverse?: number;
    feedback: number;
    freeze?: boolean;
}

export interface GranulatorOptions {
    /** Length of the live capture buffer in seconds (default 4). */
    bufferSeconds?: number;
    /** Gain applied to the wet signal to roughly level-match the dry signal. */
    wetMakeup?: number;
}

/**
 * Sample-by-sample stereo live granulator DSP used by the main-thread
 * ScriptProcessorNode fallback (e.g. non-HTTPS dev hosts such as http://doomloop.cc,
 * LAN IPs, or environments where AudioWorklet is blocked).
 *
 * Kept algorithmically identical to DoomLoopGranulatorProcessor below.
 */
export class GranulatorCore {
    public readonly bufferLength: number;
    private readonly sampleRate: number;
    private readonly bufferL: Float32Array;
    private readonly bufferR: Float32Array;
    public writeHead = 0;
    public filled = 0;

    private readonly maxGrains = 32;
    private readonly gActive = new Uint8Array(32);
    private readonly gPos = new Float64Array(32);
    private readonly gAge = new Float64Array(32);
    private readonly gLen = new Float64Array(32);
    private readonly gRate = new Float64Array(32);
    private readonly gPanL = new Float32Array(32);
    private readonly gPanR = new Float32Array(32);
    private spawnCounter = 0;
    private wasFreezeRequested = false;
    private freezeArmedAtFill = 0;

    constructor(sampleRate: number, bufferSeconds: number) {
        this.sampleRate = sampleRate;
        const seconds = Math.max(1, Math.min(60, Number(bufferSeconds) || 4));
        this.bufferLength = Math.max(4096, Math.ceil(sampleRate * seconds));
        this.bufferL = new Float32Array(this.bufferLength);
        this.bufferR = new Float32Array(this.bufferLength);
    }

    public clear() {
        this.bufferL.fill(0);
        this.bufferR.fill(0);
        this.gActive.fill(0);
        this.writeHead = 0;
        this.filled = 0;
        this.spawnCounter = 0;
        this.wasFreezeRequested = false;
        this.freezeArmedAtFill = 0;
    }

    public process(
        inL: Float32Array | null,
        inR: Float32Array | null,
        outL: Float32Array,
        outR: Float32Array,
        params: GranulateParams
    ) {
        const sr = this.sampleRate;
        const bufLen = this.bufferLength;
        const grainSize = Math.max(0.02, Math.min(2.0, params.grainSize));
        const density = Math.max(0, Math.min(1, params.density));
        const pitch = Math.max(-24, Math.min(24, params.pitch));
        const shimmer = Math.max(0, Math.min(1, params.shimmer ?? 0));
        const reverse = Math.max(0, Math.min(1, params.reverse ?? 0));
        const feedback = Math.max(0, Math.min(0.9, params.feedback));
        const freezeRequested = Boolean(params.freeze);

        const targetGrainSamples = Math.max(256, Math.min(Math.floor(bufLen / 3), Math.round(grainSize * sr)));

        // If Freeze is toggled ON while we already have audio, freeze immediately.
        // If Freeze was already ON when starting from an empty buffer, capture ~3s first.
        if (freezeRequested && !this.wasFreezeRequested) {
            this.freezeArmedAtFill = this.filled > 2048
                ? this.filled
                : Math.min(bufLen, Math.ceil(sr * 3));
        }
        this.wasFreezeRequested = freezeRequested;

        const frozen = freezeRequested && this.filled >= Math.max(2048, this.freezeArmedAtFill);
        const spray = frozen ? Math.max(0.15, Math.max(0, Math.min(1, params.spray))) : Math.max(0, Math.min(1, params.spray));

        const baseRate = Math.pow(2, pitch / 12);
        const targetOverlap = 1.5 + density * 12.5;
        const normGain = 1.0 / Math.sqrt(Math.max(1.0, targetOverlap * 0.45));
        const hannTable = SHARED_HANN_TABLE;
        const numFrames = outL.length;

        for (let i = 0; i < numFrames; i++) {
            if (this.spawnCounter <= 0) {
                let slot = -1;
                for (let g = 0; g < this.maxGrains; g++) {
                    if (this.gActive[g] === 0) {
                        slot = g;
                        break;
                    }
                }

                if (this.filled <= 1024) {
                    this.spawnCounter = 256;
                } else {
                    const available = Math.min(bufLen, this.filled);
                    // Subtle organic detune proportional to spray so even static drones shimmer
                    const detuneCents = (Math.random() * 2 - 1) * 7.0 * spray;
                    const isShimmer = shimmer > 0 && Math.random() < shimmer;
                    const isReverse = reverse > 0 && Math.random() < reverse;
                    const absRate = Math.min(8.0, baseRate * (isShimmer ? 2.0 : 1.0) * Math.pow(2, detuneCents / 1200));

                    // Scale grain length to what has actually been recorded so grains begin
                    // immediately (~25ms) instead of waiting a full grainSize after startup.
                    const wrapDivisor = (!frozen && isReverse) ? (1.0 + absRate) : Math.max(1.0, absRate);
                    const maxSafeLen = Math.min(
                        Math.floor((available - 512) / Math.max(1.0, absRate)),
                        Math.floor((bufLen - 512) / wrapDivisor)
                    );
                    const grainSamples = Math.max(256, Math.min(targetGrainSamples, maxSafeLen));

                    if (slot !== -1 && grainSamples >= 256 && maxSafeLen >= 256) {
                        let minDelay: number;
                        let maxDelay: number;
                        if (isReverse) {
                            minDelay = 256;
                            const availMax = available - Math.ceil(absRate * grainSamples) - 256;
                            maxDelay = frozen
                                ? availMax
                                : Math.min(availMax, bufLen - Math.ceil((1.0 + absRate) * grainSamples) - 256);
                        } else if (frozen) {
                            minDelay = Math.ceil(absRate * grainSamples) + 256;
                            maxDelay = available - 256;
                        } else {
                            minDelay = Math.ceil(Math.max(0, (absRate - 1.0) * grainSamples)) + 256;
                            maxDelay = Math.min(
                                available - 256,
                                bufLen - Math.ceil(Math.max(0, (1.0 - absRate) * grainSamples)) - 256
                            );
                        }
                        const sprayRange = Math.max(0, maxDelay - minDelay);
                        const sprayOffset = Math.random() * spray * sprayRange;

                        let startPos = this.writeHead - minDelay - sprayOffset;
                        while (startPos < 0) startPos += bufLen;
                        while (startPos >= bufLen) startPos -= bufLen;

                        const pan = (Math.random() * 2 - 1) * (0.2 + 0.7 * spray);
                        const angle = (pan + 1) * 0.7853981633974483; // PI / 4
                        const grainGain = isShimmer ? 0.85 : 1.0;

                        this.gActive[slot] = 1;
                        this.gPos[slot] = startPos;
                        this.gAge[slot] = 0;
                        this.gLen[slot] = grainSamples;
                        this.gRate[slot] = isReverse ? -absRate : absRate;
                        this.gPanL[slot] = Math.cos(angle) * grainGain;
                        this.gPanR[slot] = Math.sin(angle) * grainGain;
                    }

                    const baseInterval = grainSamples / targetOverlap;
                    const jitter = 1.0 + (Math.random() * 2 - 1) * 0.35 * spray;
                    this.spawnCounter = Math.max(64, baseInterval * jitter);
                }
            }
            this.spawnCounter -= 1;

            let wetL = 0;
            let wetR = 0;

            for (let g = 0; g < this.maxGrains; g++) {
                if (this.gActive[g] === 0) continue;

                const age = this.gAge[g];
                const len = this.gLen[g];
                const win = hannTable[((age * 1024) / len) | 0];

                const pos = this.gPos[g];
                const idx0 = pos | 0;
                const frac = pos - idx0;
                let idx1 = idx0 + 1;
                if (idx1 >= bufLen) idx1 -= bufLen;

                const sL = this.bufferL[idx0] + frac * (this.bufferL[idx1] - this.bufferL[idx0]);
                const sR = this.bufferR[idx0] + frac * (this.bufferR[idx1] - this.bufferR[idx0]);

                wetL += sL * win * this.gPanL[g];
                wetR += sR * win * this.gPanR[g];

                let nextPos = pos + this.gRate[g];
                if (nextPos >= bufLen) nextPos -= bufLen;
                else if (nextPos < 0) nextPos += bufLen;
                this.gPos[g] = nextPos;

                const nextAge = age + 1;
                if (nextAge >= len) {
                    this.gActive[g] = 0;
                } else {
                    this.gAge[g] = nextAge;
                }
            }

            wetL *= normGain;
            wetR *= normGain;

            if (!frozen) {
                const dryL = inL ? inL[i] : 0;
                const dryR = inR ? inR[i] : 0;
                const xL = dryL + wetL * feedback;
                const xR = dryR + wetR * feedback;
                this.bufferL[this.writeHead] = xL > 3 ? 1 : (xL < -3 ? -1 : (xL * (27 + xL * xL)) / (27 + 9 * xL * xL));
                this.bufferR[this.writeHead] = xR > 3 ? 1 : (xR < -3 ? -1 : (xR * (27 + xR * xR)) / (27 + 9 * xR * xR));
                this.writeHead += 1;
                if (this.writeHead >= bufLen) this.writeHead = 0;
                if (this.filled < bufLen) this.filled += 1;
            }

            outL[i] = wetL;
            if (outR !== outL) {
                outR[i] = wetR;
            }
        }
    }
}

const GRANULATOR_PROCESSOR_CODE = `
class DoomLoopGranulatorProcessor extends AudioWorkletProcessor {
    static get parameterDescriptors() {
        return [
            { name: 'grainSize', defaultValue: 0.4, minValue: 0.02, maxValue: 2.0, automationRate: 'k-rate' },
            { name: 'density', defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
            { name: 'spray', defaultValue: 0.4, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
            { name: 'pitch', defaultValue: 0, minValue: -24, maxValue: 24, automationRate: 'k-rate' },
            { name: 'shimmer', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
            { name: 'reverse', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
            { name: 'feedback', defaultValue: 0.3, minValue: 0, maxValue: 0.9, automationRate: 'k-rate' },
            { name: 'freeze', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' }
        ];
    }

    constructor(options) {
        super();
        const opts = (options && options.processorOptions) || {};
        const seconds = Math.max(1, Math.min(60, Number(opts.bufferSeconds) || 4));
        this.bufferLength = Math.max(4096, Math.ceil(sampleRate * seconds));
        this.bufferL = new Float32Array(this.bufferLength);
        this.bufferR = new Float32Array(this.bufferLength);
        this.writeHead = 0;
        this.filled = 0;
        this.wasFreezeRequested = false;
        this.freezeArmedAtFill = 0;
        this.reportedReady = false;

        this.maxGrains = 32;
        this.gActive = new Uint8Array(this.maxGrains);
        this.gPos = new Float64Array(this.maxGrains);
        this.gAge = new Float64Array(this.maxGrains);
        this.gLen = new Float64Array(this.maxGrains);
        this.gRate = new Float64Array(this.maxGrains);
        this.gPanL = new Float32Array(this.maxGrains);
        this.gPanR = new Float32Array(this.maxGrains);

        this.spawnCounter = 0;
        this.hannTable = new Float32Array(1025);
        for (let k = 0; k <= 1024; k++) {
            this.hannTable[k] = 0.5 * (1.0 - Math.cos((6.283185307179586 * k) / 1024));
        }

        this.port.onmessage = (e) => {
            if (e.data === 'clear') {
                this.bufferL.fill(0);
                this.bufferR.fill(0);
                this.gActive.fill(0);
                this.writeHead = 0;
                this.filled = 0;
                this.spawnCounter = 0;
                this.wasFreezeRequested = false;
                this.freezeArmedAtFill = 0;
            }
        };
    }

    process(inputs, outputs, parameters) {
        if (!this.reportedReady) {
            this.reportedReady = true;
            try { this.port.postMessage('ready'); } catch {}
        }

        const input = inputs[0];
        const output = outputs[0];
        if (!output || output.length === 0) return true;

        const outL = output[0];
        const outR = output[1] || output[0];
        const inL = input && input[0] && input[0].length > 0 ? input[0] : null;
        const inR = input && input[1] && input[1].length > 0 ? input[1] : inL;

        const bufLen = this.bufferLength;
        const grainSize = parameters.grainSize[0];
        const density = parameters.density[0];
        const pitch = parameters.pitch[0];
        const shimmer = parameters.shimmer[0];
        const reverse = parameters.reverse[0];
        const feedback = parameters.feedback[0];
        const freezeRequested = parameters.freeze[0] >= 0.5;

        const targetGrainSamples = Math.max(256, Math.min(Math.floor(bufLen / 3), Math.round(grainSize * sampleRate)));

        if (freezeRequested && !this.wasFreezeRequested) {
            this.freezeArmedAtFill = this.filled > 2048
                ? this.filled
                : Math.min(bufLen, Math.ceil(sampleRate * 3));
        }
        this.wasFreezeRequested = freezeRequested;

        const frozen = freezeRequested && this.filled >= Math.max(2048, this.freezeArmedAtFill);
        const spray = frozen ? Math.max(0.15, parameters.spray[0]) : parameters.spray[0];

        const baseRate = Math.pow(2, pitch / 12);
        const targetOverlap = 1.5 + density * 12.5;
        const normGain = 1.0 / Math.sqrt(Math.max(1.0, targetOverlap * 0.45));
        const hannTable = this.hannTable;

        const numFrames = outL.length;

        for (let i = 0; i < numFrames; i++) {
            if (this.spawnCounter <= 0) {
                let slot = -1;
                for (let g = 0; g < this.maxGrains; g++) {
                    if (this.gActive[g] === 0) {
                        slot = g;
                        break;
                    }
                }

                if (this.filled <= 1024) {
                    this.spawnCounter = 256;
                } else {
                    const available = Math.min(bufLen, this.filled);
                    const detuneCents = (Math.random() * 2 - 1) * 7.0 * spray;
                    const isShimmer = shimmer > 0 && Math.random() < shimmer;
                    const isReverse = reverse > 0 && Math.random() < reverse;
                    const absRate = Math.min(8.0, baseRate * (isShimmer ? 2.0 : 1.0) * Math.pow(2, detuneCents / 1200));

                    const wrapDivisor = (!frozen && isReverse) ? (1.0 + absRate) : Math.max(1.0, absRate);
                    const maxSafeLen = Math.min(
                        Math.floor((available - 512) / Math.max(1.0, absRate)),
                        Math.floor((bufLen - 512) / wrapDivisor)
                    );
                    const grainSamples = Math.max(256, Math.min(targetGrainSamples, maxSafeLen));

                    if (slot !== -1 && grainSamples >= 256 && maxSafeLen >= 256) {
                        let minDelay;
                        let maxDelay;
                        if (isReverse) {
                            minDelay = 256;
                            const availMax = available - Math.ceil(absRate * grainSamples) - 256;
                            maxDelay = frozen
                                ? availMax
                                : Math.min(availMax, bufLen - Math.ceil((1.0 + absRate) * grainSamples) - 256);
                        } else if (frozen) {
                            minDelay = Math.ceil(absRate * grainSamples) + 256;
                            maxDelay = available - 256;
                        } else {
                            minDelay = Math.ceil(Math.max(0, (absRate - 1.0) * grainSamples)) + 256;
                            maxDelay = Math.min(
                                available - 256,
                                bufLen - Math.ceil(Math.max(0, (1.0 - absRate) * grainSamples)) - 256
                            );
                        }
                        const sprayRange = Math.max(0, maxDelay - minDelay);
                        const sprayOffset = Math.random() * spray * sprayRange;

                        let startPos = this.writeHead - minDelay - sprayOffset;
                        while (startPos < 0) startPos += bufLen;
                        while (startPos >= bufLen) startPos -= bufLen;

                        const pan = (Math.random() * 2 - 1) * (0.2 + 0.7 * spray);
                        const angle = (pan + 1) * 0.7853981633974483; // PI / 4
                        const grainGain = isShimmer ? 0.85 : 1.0;

                        this.gActive[slot] = 1;
                        this.gPos[slot] = startPos;
                        this.gAge[slot] = 0;
                        this.gLen[slot] = grainSamples;
                        this.gRate[slot] = isReverse ? -absRate : absRate;
                        this.gPanL[slot] = Math.cos(angle) * grainGain;
                        this.gPanR[slot] = Math.sin(angle) * grainGain;
                    }

                    const baseInterval = grainSamples / targetOverlap;
                    const jitter = 1.0 + (Math.random() * 2 - 1) * 0.35 * spray;
                    this.spawnCounter = Math.max(64, baseInterval * jitter);
                }
            }
            this.spawnCounter -= 1;

            let wetL = 0;
            let wetR = 0;

            for (let g = 0; g < this.maxGrains; g++) {
                if (this.gActive[g] === 0) continue;

                const age = this.gAge[g];
                const len = this.gLen[g];
                const win = hannTable[((age * 1024) / len) | 0];

                const pos = this.gPos[g];
                const idx0 = pos | 0;
                const frac = pos - idx0;
                let idx1 = idx0 + 1;
                if (idx1 >= bufLen) idx1 -= bufLen;

                const sL = this.bufferL[idx0] + frac * (this.bufferL[idx1] - this.bufferL[idx0]);
                const sR = this.bufferR[idx0] + frac * (this.bufferR[idx1] - this.bufferR[idx0]);

                wetL += sL * win * this.gPanL[g];
                wetR += sR * win * this.gPanR[g];

                let nextPos = pos + this.gRate[g];
                if (nextPos >= bufLen) nextPos -= bufLen;
                else if (nextPos < 0) nextPos += bufLen;
                this.gPos[g] = nextPos;

                const nextAge = age + 1;
                if (nextAge >= len) {
                    this.gActive[g] = 0;
                } else {
                    this.gAge[g] = nextAge;
                }
            }

            wetL *= normGain;
            wetR *= normGain;

            if (!frozen) {
                const dryL = inL ? inL[i] : 0;
                const dryR = inR ? inR[i] : 0;
                const xL = dryL + wetL * feedback;
                const xR = dryR + wetR * feedback;
                this.bufferL[this.writeHead] = xL > 3 ? 1 : (xL < -3 ? -1 : (xL * (27 + xL * xL)) / (27 + 9 * xL * xL));
                this.bufferR[this.writeHead] = xR > 3 ? 1 : (xR < -3 ? -1 : (xR * (27 + xR * xR)) / (27 + 9 * xR * xR));
                this.writeHead += 1;
                if (this.writeHead >= bufLen) this.writeHead = 0;
                if (this.filled < bufLen) this.filled += 1;
            }

            outL[i] = wetL;
            if (outR !== outL) {
                outR[i] = wetR;
            }
        }

        return true;
    }
}

registerProcessor('${PROCESSOR_NAME}', DoomLoopGranulatorProcessor);
`;

function unwrapNativeContext(context: Tone.BaseContext): AudioContext | null {
    const raw = context.rawContext as unknown as { _nativeContext?: AudioContext } & AudioContext;
    if (!raw) return null;
    if (typeof BaseAudioContext !== 'undefined' && raw instanceof BaseAudioContext) {
        return raw as AudioContext;
    }
    if (raw._nativeContext) {
        return raw._nativeContext;
    }
    return null;
}

function unwrapNativeGain(toneGain: Tone.Gain): GainNode | null {
    const inner = toneGain.input as unknown as { _nativeAudioNode?: GainNode } & GainNode;
    if (!inner) return null;
    if (typeof AudioNode !== 'undefined' && inner instanceof AudioNode) {
        return inner as GainNode;
    }
    if (inner._nativeAudioNode) {
        return inner._nativeAudioNode;
    }
    return null;
}

/**
 * 100%-wet live granulator send-return processor (mirrors TrackBus's Tone.Reverb).
 *
 * Individual sounds feed `input` via their per-sound granulator send gain; `output`
 * emits only the synthesized grain cloud. The DSP engine is instantiated lazily the
 * first time `activate()` is called (when at least one sound sends > 0 to it).
 *
 * Uses a native AudioWorkletNode when running in a secure context (HTTPS / localhost),
 * and automatically falls back to a native ScriptProcessorNode running the identical
 * GranulatorCore DSP when AudioWorklet is unavailable (e.g. HTTP LAN / custom dev host
 * like http://doomloop.cc) or fails to initialise.
 */
export class GranulatorEffect extends Tone.ToneAudioNode<Tone.ToneAudioNodeOptions> {
    public readonly name = 'GranulatorEffect';
    public readonly input: Tone.Gain;
    public readonly output: Tone.Gain;

    private wetGain: Tone.Gain;

    private workletNode: AudioWorkletNode | null = null;
    private scriptNode: ScriptProcessorNode | null = null;
    private fallbackCore: GranulatorCore | null = null;
    private silentSink: GainNode | null = null;
    private keepAliveSource: ConstantSourceNode | null = null;
    private watchdogTimer: ReturnType<typeof setInterval> | null = null;

    private loadingStarted = false;
    private engineReady = false;
    private activated = false;
    private silenced = false;
    private isDisposed = false;
    private readonly bufferSeconds: number;
    private readonly wetMakeup: number;

    private currentParams: GranulateParams = {
        grainSize: 0.4,
        density: 0.5,
        spray: 0.4,
        pitch: 0,
        shimmer: 0,
        reverse: 0,
        feedback: 0.3,
        freeze: false
    };

    private static moduleLoadPromises = new WeakMap<AudioContext, Promise<void>>();
    private static blobUrl: string | null = null;

    constructor(options: GranulatorOptions = {}) {
        super();
        this.bufferSeconds = options.bufferSeconds ?? 4;
        this.wetMakeup = options.wetMakeup ?? 1.5;

        this.input = new Tone.Gain(1);
        this.output = new Tone.Gain(1);
        this.wetGain = new Tone.Gain(0);

        this.wetGain.connect(this.output);
    }

    private static getModuleUrl(): string {
        if (!GranulatorEffect.blobUrl) {
            const blob = new Blob([GRANULATOR_PROCESSOR_CODE], { type: 'application/javascript' });
            GranulatorEffect.blobUrl = URL.createObjectURL(blob);
        }
        return GranulatorEffect.blobUrl;
    }

    private static ensureNativeWorkletModule(nativeCtx: AudioContext): Promise<void> {
        let promise = GranulatorEffect.moduleLoadPromises.get(nativeCtx);
        if (!promise) {
            promise = nativeCtx.audioWorklet.addModule(GranulatorEffect.getModuleUrl()).catch(err => {
                GranulatorEffect.moduleLoadPromises.delete(nativeCtx);
                throw err;
            });
            GranulatorEffect.moduleLoadPromises.set(nativeCtx, promise);
        }
        return promise;
    }

    /**
     * standardized-audio-context disconnects passive GainNodes at the native WebAudio
     * layer until an active standardized-audio-context source feeds them. Because our
     * DSP node connects at the native layer (and continues outputting during Freeze
     * even after track oscillators stop), we attach a started 0-offset ConstantSource
     * so input, wetGain, and output remain permanently active in the graph.
     */
    private ensureKeepAlive() {
        if (this.keepAliveSource || this.isDisposed) return;
        try {
            const src = this.context.createConstantSource();
            src.offset.value = 0;
            src.start();
            Tone.connect(src, this.input);
            Tone.connect(src, this.wetGain);
            this.keepAliveSource = src;
        } catch (err) {
            console.warn('[GranulatorEffect] Could not start keep-alive source', err);
        }
    }

    private ensureSilentSink(nativeCtx: AudioContext): GainNode {
        if (!this.silentSink) {
            const sink = nativeCtx.createGain();
            sink.gain.value = 0;
            sink.connect(nativeCtx.destination);
            this.silentSink = sink;
        }
        return this.silentSink;
    }

    private startScriptProcessorFallback(
        nativeCtx: AudioContext,
        nativeInput: GainNode,
        nativeWet: GainNode
    ) {
        if (this.isDisposed || this.scriptNode) return;

        if (this.watchdogTimer) {
            clearInterval(this.watchdogTimer);
            this.watchdogTimer = null;
        }
        if (this.workletNode) {
            try {
                nativeInput.disconnect(this.workletNode);
            } catch { /* ignore */ }
            try {
                this.workletNode.disconnect();
            } catch { /* ignore */ }
            this.workletNode = null;
        }

        const core = new GranulatorCore(nativeCtx.sampleRate, this.bufferSeconds);
        const sp = nativeCtx.createScriptProcessor(2048, 2, 2);
        sp.onaudioprocess = (e: AudioProcessingEvent) => {
            if (this.isDisposed) return;
            const inBuf = e.inputBuffer;
            const outBuf = e.outputBuffer;
            const inL = inBuf.numberOfChannels > 0 ? inBuf.getChannelData(0) : null;
            const inR = inBuf.numberOfChannels > 1 ? inBuf.getChannelData(1) : inL;
            const outL = outBuf.getChannelData(0);
            const outR = outBuf.numberOfChannels > 1 ? outBuf.getChannelData(1) : outL;
            core.process(inL, inR, outL, outR, this.currentParams);
        };

        nativeInput.connect(sp);
        sp.connect(nativeWet);
        sp.connect(this.ensureSilentSink(nativeCtx));

        this.fallbackCore = core;
        this.scriptNode = sp;
        this.engineReady = true;
        this.updateWetGain();
    }

    private ensureEngine() {
        if (this.engineReady || this.loadingStarted || this.isDisposed) return;
        this.loadingStarted = true;

        this.ensureKeepAlive();

        const nativeCtx = unwrapNativeContext(this.context);
        const nativeInput = unwrapNativeGain(this.input);
        const nativeWet = unwrapNativeGain(this.wetGain);

        if (!nativeCtx || !nativeInput || !nativeWet) {
            console.warn('[GranulatorEffect] Unable to unwrap native Web Audio nodes');
            this.loadingStarted = false;
            return;
        }

        const canUseWorklet =
            typeof window !== 'undefined' &&
            window.isSecureContext &&
            Boolean(nativeCtx.audioWorklet) &&
            typeof window.AudioWorkletNode === 'function';

        if (!canUseWorklet) {
            this.startScriptProcessorFallback(nativeCtx, nativeInput, nativeWet);
            return;
        }

        GranulatorEffect.ensureNativeWorkletModule(nativeCtx)
            .then(() => {
                if (this.isDisposed) return;
                const node = new window.AudioWorkletNode(nativeCtx, PROCESSOR_NAME, {
                    numberOfInputs: 1,
                    numberOfOutputs: 1,
                    outputChannelCount: [2],
                    channelCount: 2,
                    channelCountMode: 'explicit',
                    processorOptions: { bufferSeconds: this.bufferSeconds }
                });

                let confirmedRunning = false;
                node.port.onmessage = (e) => {
                    if (e.data === 'ready') {
                        confirmedRunning = true;
                        if (this.watchdogTimer) {
                            clearInterval(this.watchdogTimer);
                            this.watchdogTimer = null;
                        }
                    }
                };
                node.onprocessorerror = () => {
                    this.startScriptProcessorFallback(nativeCtx, nativeInput, nativeWet);
                };

                nativeInput.connect(node);
                node.connect(nativeWet);
                node.connect(this.ensureSilentSink(nativeCtx));

                this.workletNode = node;
                this.engineReady = true;
                this.applyWorkletParams();
                this.updateWetGain();

                // Watchdog: if the AudioContext is running for >400ms without the worklet
                // ever invoking process(), fall back to ScriptProcessorNode automatically.
                let runningTicks = 0;
                this.watchdogTimer = setInterval(() => {
                    if (confirmedRunning || this.isDisposed) {
                        if (this.watchdogTimer) {
                            clearInterval(this.watchdogTimer);
                            this.watchdogTimer = null;
                        }
                        return;
                    }
                    if (nativeCtx.state === 'running') {
                        runningTicks += 1;
                        if (runningTicks >= 2) {
                            this.startScriptProcessorFallback(nativeCtx, nativeInput, nativeWet);
                        }
                    }
                }, 200);
            })
            .catch(err => {
                console.warn('[GranulatorEffect] AudioWorklet unavailable, using ScriptProcessor fallback:', err);
                this.startScriptProcessorFallback(nativeCtx, nativeInput, nativeWet);
            });
    }

    private applyWorkletParams() {
        if (!this.workletNode || this.isDisposed) return;
        const nativeCtx = unwrapNativeContext(this.context);
        const now = nativeCtx ? nativeCtx.currentTime : this.context.currentTime;
        const params = this.workletNode.parameters;
        params.get('grainSize')?.setTargetAtTime(this.currentParams.grainSize, now, 0.03);
        params.get('density')?.setTargetAtTime(this.currentParams.density, now, 0.03);
        params.get('spray')?.setTargetAtTime(this.currentParams.spray, now, 0.03);
        params.get('pitch')?.setTargetAtTime(this.currentParams.pitch, now, 0.03);
        params.get('shimmer')?.setTargetAtTime(this.currentParams.shimmer ?? 0, now, 0.03);
        params.get('reverse')?.setTargetAtTime(this.currentParams.reverse ?? 0, now, 0.03);
        params.get('feedback')?.setTargetAtTime(this.currentParams.feedback, now, 0.03);
        const freeze = params.get('freeze');
        if (freeze) {
            freeze.cancelScheduledValues(now);
            freeze.setValueAtTime(this.currentParams.freeze ? 1 : 0, now);
        }
    }

    private updateWetGain() {
        if (this.isDisposed || this.silenced) return;
        const target = (this.engineReady && this.activated) ? this.wetMakeup : 0;
        this.wetGain.gain.rampTo(target, 0.1);
    }

    /** Wake up the granulator DSP when at least one sound sends audio to it. */
    public activate() {
        if (this.isDisposed) return;
        this.activated = true;
        this.silenced = false;
        this.ensureEngine();
        this.updateWetGain();
    }

    public setParams(params: GranulateParams) {
        this.currentParams = { ...params };
        if (this.activated) {
            this.silenced = false;
        }
        this.updateWetGain();
        this.applyWorkletParams();
    }

    /** Immediately fade out the wet return. Re-enabled by activate() / setParams(). */
    public silenceWet(rampTime = 0.05) {
        if (this.isDisposed) return;
        this.silenced = true;
        this.wetGain.gain.cancelScheduledValues(this.context.currentTime);
        this.wetGain.gain.rampTo(0, rampTime);
    }

    /** Wipe the capture buffer and kill all grains. */
    public clear() {
        if (this.isDisposed) return;
        if (this.workletNode) {
            try {
                this.workletNode.port.postMessage('clear');
            } catch { /* ignore */ }
        }
        if (this.fallbackCore) {
            this.fallbackCore.clear();
        }
    }

    public dispose(): this {
        this.isDisposed = true;
        if (this.watchdogTimer) {
            clearInterval(this.watchdogTimer);
            this.watchdogTimer = null;
        }
        if (this.workletNode) {
            try {
                this.workletNode.port.onmessage = null;
                this.workletNode.onprocessorerror = null;
                this.workletNode.disconnect();
            } catch { /* ignore */ }
            this.workletNode = null;
        }
        if (this.scriptNode) {
            try {
                this.scriptNode.onaudioprocess = null;
                this.scriptNode.disconnect();
            } catch { /* ignore */ }
            this.scriptNode = null;
        }
        if (this.silentSink) {
            try {
                this.silentSink.disconnect();
            } catch { /* ignore */ }
            this.silentSink = null;
        }
        if (this.keepAliveSource) {
            try {
                this.keepAliveSource.stop();
                this.keepAliveSource.disconnect();
            } catch { /* ignore */ }
            this.keepAliveSource = null;
        }
        this.fallbackCore = null;
        this.input.dispose();
        this.output.dispose();
        this.wetGain.dispose();
        super.dispose();
        return this;
    }
}
