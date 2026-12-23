import * as Tone from 'tone';

export type NativeNoiseType = 'white' | 'pink' | 'brown';

const PROCESSOR_NAME = 'doom-loop-noise-v1';

const WORKLET_CODE = `
class DoomLoopNoiseProcessor extends AudioWorkletProcessor {
    constructor(options) {
        super();
        const initialType = options && options.processorOptions && options.processorOptions.type;
        this.noiseType = initialType || 'brown';
        this.running = false;
        this.disposed = false;
        // Independent stereo filter state (exact Tone.Noise white/pink/brown formulas)
        this.brown = [0, 0];
        this.pink = [
            [0, 0, 0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0, 0, 0]
        ];
        this.port.onmessage = (e) => {
            const msg = e.data;
            if (!msg) return;
            if (msg.type === 'setType' && msg.noiseType) {
                this.noiseType = msg.noiseType;
            } else if (msg.type === 'start') {
                this.running = true;
            } else if (msg.type === 'stop') {
                this.running = false;
            } else if (msg.type === 'dispose') {
                this.running = false;
                this.disposed = true;
            }
        };
    }

    process(_inputs, outputs) {
        if (this.disposed) return false;
        const output = outputs[0];
        if (!output || output.length === 0) return true;

        const numChannels = Math.min(2, output.length);
        const len = output[0].length;

        if (!this.running) {
            for (let c = 0; c < output.length; c++) {
                output[c].fill(0);
            }
            return true;
        }

        const kind = this.noiseType;
        if (kind === 'white') {
            for (let c = 0; c < numChannels; c++) {
                const ch = output[c];
                for (let i = 0; i < len; i++) {
                    ch[i] = Math.random() * 2 - 1;
                }
            }
        } else if (kind === 'pink') {
            for (let c = 0; c < numChannels; c++) {
                const ch = output[c];
                const s = this.pink[c];
                let b0 = s[0], b1 = s[1], b2 = s[2], b3 = s[3], b4 = s[4], b5 = s[5], b6 = s[6];
                for (let i = 0; i < len; i++) {
                    const white = Math.random() * 2 - 1;
                    b0 = 0.99886 * b0 + white * 0.0555179;
                    b1 = 0.99332 * b1 + white * 0.0750759;
                    b2 = 0.96900 * b2 + white * 0.1538520;
                    b3 = 0.86650 * b3 + white * 0.3104856;
                    b4 = 0.55000 * b4 + white * 0.5329522;
                    b5 = -0.7616 * b5 - white * 0.0168980;
                    ch[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
                    b6 = white * 0.115926;
                }
                s[0] = b0; s[1] = b1; s[2] = b2; s[3] = b3; s[4] = b4; s[5] = b5; s[6] = b6;
            }
        } else {
            // brown
            for (let c = 0; c < numChannels; c++) {
                const ch = output[c];
                let lastOut = this.brown[c];
                for (let i = 0; i < len; i++) {
                    const white = Math.random() * 2 - 1;
                    lastOut = (lastOut + 0.02 * white) / 1.02;
                    let sample = lastOut * 3.5;
                    if (sample > 1) sample = 1;
                    else if (sample < -1) sample = -1;
                    ch[i] = sample;
                }
                this.brown[c] = lastOut;
            }
        }

        // Mirror channel 0 to any extra channels if > 2
        for (let c = 2; c < output.length; c++) {
            output[c].set(output[0]);
        }

        return true;
    }
}

registerProcessor('${PROCESSOR_NAME}', DoomLoopNoiseProcessor);
`;

const registeredContexts = new WeakMap<AudioContext, Promise<boolean>>();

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

function ensureWorkletRegistered(nativeCtx: AudioContext): Promise<boolean> {
    const existing = registeredContexts.get(nativeCtx);
    if (existing) return existing;

    if (!nativeCtx.audioWorklet || typeof AudioWorkletNode === 'undefined') {
        const p = Promise.resolve(false);
        registeredContexts.set(nativeCtx, p);
        return p;
    }

    const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    const p = nativeCtx.audioWorklet
        .addModule(url)
        .then(() => {
            URL.revokeObjectURL(url);
            return true;
        })
        .catch(() => {
            URL.revokeObjectURL(url);
            return false;
        });

    registeredContexts.set(nativeCtx, p);
    return p;
}

/**
 * Infinite, truly non-looping stereo noise generator (white, pink, brown).
 * Replaces Tone.Noise (which loops a hardcoded 5-second AudioBuffer) with real-time
 * sample-by-sample synthesis in an AudioWorklet (with ScriptProcessorNode fallback).
 */
export class ContinuousNoise {
    public readonly output: Tone.Gain;
    private _type: NativeNoiseType;
    private running = false;
    private disposed = false;

    private workletNode: AudioWorkletNode | null = null;
    private scriptNode: ScriptProcessorNode | null = null;
    private keepAliveSource: ConstantSourceNode | null = null;
    private silentSink: GainNode | null = null;
    private setupStarted = false;

    // Fallback ScriptProcessor filter state
    private brownState = [0, 0];
    private pinkState = [
        [0, 0, 0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0, 0, 0],
    ];

    constructor(type: NativeNoiseType = 'brown') {
        this._type = type;
        this.output = new Tone.Gain(1);
    }

    public get type(): NativeNoiseType {
        return this._type;
    }

    public set type(next: NativeNoiseType) {
        this._type = next;
        this.workletNode?.port.postMessage({ type: 'setType', noiseType: next });
    }

    public chain(...nodes: Tone.ToneAudioNode[]) {
        this.output.chain(...nodes);
        return this;
    }

    public start() {
        if (this.disposed) return;
        this.running = true;
        if (!this.setupStarted) {
            this.setupNode();
        } else {
            this.workletNode?.port.postMessage({ type: 'start' });
        }
    }

    public stop() {
        this.running = false;
        this.workletNode?.port.postMessage({ type: 'stop' });
    }

    /**
     * standardized-audio-context disconnects passive GainNodes at the native WebAudio
     * layer until an active standardized-audio-context source feeds them. Because our
     * native AudioWorkletNode / ScriptProcessorNode connects at the native layer, we
     * attach a started 0-offset ConstantSource so `this.output` stays active in the graph.
     */
    private ensureKeepAlive() {
        if (this.keepAliveSource || this.disposed) return;
        try {
            const src = Tone.getContext().createConstantSource();
            src.offset.value = 0;
            src.start();
            Tone.connect(src, this.output);
            this.keepAliveSource = src;
        } catch {
            // Ignore if context is unavailable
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

    private setupNode() {
        this.setupStarted = true;
        this.ensureKeepAlive();

        const nativeCtx = unwrapNativeContext(Tone.getContext());
        const nativeOut = unwrapNativeGain(this.output);
        if (!nativeCtx || !nativeOut) return;

        const canUseWorklet =
            typeof window !== 'undefined' &&
            window.isSecureContext &&
            Boolean(nativeCtx.audioWorklet) &&
            typeof window.AudioWorkletNode === 'function';

        if (!canUseWorklet) {
            this.setupScriptProcessorFallback(nativeCtx, nativeOut);
            return;
        }

        ensureWorkletRegistered(nativeCtx).then((ok) => {
            if (this.disposed) return;
            if (ok) {
                try {
                    const node = new AudioWorkletNode(nativeCtx, PROCESSOR_NAME, {
                        numberOfInputs: 0,
                        numberOfOutputs: 1,
                        outputChannelCount: [2],
                        processorOptions: { type: this._type },
                    });
                    node.connect(nativeOut);
                    this.workletNode = node;
                    node.port.postMessage({ type: 'setType', noiseType: this._type });
                    if (this.running) {
                        node.port.postMessage({ type: 'start' });
                    }
                    return;
                } catch {
                    // Fall through to ScriptProcessorNode
                }
            }
            this.setupScriptProcessorFallback(nativeCtx, nativeOut);
        });
    }

    private setupScriptProcessorFallback(nativeCtx: AudioContext, nativeOut: GainNode) {
        if (this.disposed || typeof nativeCtx.createScriptProcessor !== 'function') return;
        try {
            const node = nativeCtx.createScriptProcessor(2048, 1, 2);
            node.onaudioprocess = (event) => {
                const outL = event.outputBuffer.getChannelData(0);
                const outR = event.outputBuffer.getChannelData(1);
                const len = outL.length;
                if (!this.running || this.disposed) {
                    outL.fill(0);
                    outR.fill(0);
                    return;
                }
                const channels = [outL, outR];
                if (this._type === 'white') {
                    for (let c = 0; c < 2; c++) {
                        const ch = channels[c];
                        for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
                    }
                } else if (this._type === 'pink') {
                    for (let c = 0; c < 2; c++) {
                        const ch = channels[c];
                        const s = this.pinkState[c];
                        let b0 = s[0], b1 = s[1], b2 = s[2], b3 = s[3], b4 = s[4], b5 = s[5], b6 = s[6];
                        for (let i = 0; i < len; i++) {
                            const white = Math.random() * 2 - 1;
                            b0 = 0.99886 * b0 + white * 0.0555179;
                            b1 = 0.99332 * b1 + white * 0.0750759;
                            b2 = 0.96900 * b2 + white * 0.1538520;
                            b3 = 0.86650 * b3 + white * 0.3104856;
                            b4 = 0.55000 * b4 + white * 0.5329522;
                            b5 = -0.7616 * b5 - white * 0.0168980;
                            ch[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
                            b6 = white * 0.115926;
                        }
                        s[0] = b0; s[1] = b1; s[2] = b2; s[3] = b3; s[4] = b4; s[5] = b5; s[6] = b6;
                    }
                } else {
                    for (let c = 0; c < 2; c++) {
                        const ch = channels[c];
                        let lastOut = this.brownState[c];
                        for (let i = 0; i < len; i++) {
                            const white = Math.random() * 2 - 1;
                            lastOut = (lastOut + 0.02 * white) / 1.02;
                            ch[i] = Math.max(-1, Math.min(1, lastOut * 3.5));
                        }
                        this.brownState[c] = lastOut;
                    }
                }
            };
            node.connect(nativeOut);
            node.connect(this.ensureSilentSink(nativeCtx));
            this.scriptNode = node;
        } catch {
            // Ignore if ScriptProcessorNode is unsupported
        }
    }

    public dispose() {
        this.disposed = true;
        this.running = false;
        if (this.workletNode) {
            try {
                this.workletNode.port.postMessage({ type: 'dispose' });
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
        if (this.keepAliveSource) {
            try {
                this.keepAliveSource.stop();
                this.keepAliveSource.disconnect();
            } catch { /* ignore */ }
            this.keepAliveSource = null;
        }
        if (this.silentSink) {
            try {
                this.silentSink.disconnect();
            } catch { /* ignore */ }
            this.silentSink = null;
        }
        this.output.dispose();
    }
}
