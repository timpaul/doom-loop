import * as Tone from 'tone';

const RECORDER_PROCESSOR_NAME = 'doom-loop-wav-recorder-v1';
const CHUNK_FRAMES = 4096;

const RECORDER_PROCESSOR_CODE = `
class DoomLoopWavRecorderProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.chunkFrames = ${CHUNK_FRAMES};
        this.buffer = new Int16Array(this.chunkFrames * 2);
        this.offset = 0;
        this.stopped = false;
        this.port.onmessage = (e) => {
            if (e.data === 'stop') {
                this.stopped = true;
                if (this.offset > 0) {
                    const tail = this.buffer.slice(0, this.offset * 2);
                    this.port.postMessage(tail.buffer, [tail.buffer]);
                    this.offset = 0;
                }
                this.port.postMessage('flushed');
            }
        };
    }

    process(inputs) {
        if (this.stopped) return false;
        const input = inputs[0];
        if (!input || input.length === 0) return true;
        const inL = input[0];
        const inR = input[1] || inL;
        if (!inL || inL.length === 0) return true;

        const len = inL.length;
        for (let i = 0; i < len; i++) {
            let l = inL[i];
            let r = inR[i];
            if (l > 1) l = 1;
            else if (l < -1) l = -1;
            if (r > 1) r = 1;
            else if (r < -1) r = -1;

            const idx = this.offset * 2;
            this.buffer[idx] = l < 0 ? l * 0x8000 : l * 0x7fff;
            this.buffer[idx + 1] = r < 0 ? r * 0x8000 : r * 0x7fff;
            this.offset++;

            if (this.offset >= this.chunkFrames) {
                const out = this.buffer;
                this.port.postMessage(out.buffer, [out.buffer]);
                this.buffer = new Int16Array(this.chunkFrames * 2);
                this.offset = 0;
            }
        }
        return true;
    }
}

registerProcessor('${RECORDER_PROCESSOR_NAME}', DoomLoopWavRecorderProcessor);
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

function unwrapNativeNode(toneNode: Tone.ToneAudioNode): AudioNode | null {
    const inner = (toneNode.output ?? toneNode) as unknown as { _nativeAudioNode?: AudioNode; _nativeNode?: AudioNode } & AudioNode;
    if (!inner) return null;
    if (typeof AudioNode !== 'undefined' && inner instanceof AudioNode) {
        return inner;
    }
    if (inner._nativeAudioNode) return inner._nativeAudioNode;
    if (inner._nativeNode) return inner._nativeNode;
    return null;
}

function buildWavHeader(dataByteLength: number, sampleRate: number, numChannels = 2, bitsPerSample = 16): ArrayBuffer {
    const header = new ArrayBuffer(44);
    const view = new DataView(header);
    const blockAlign = (numChannels * bitsPerSample) / 8;
    const byteRate = sampleRate * blockAlign;

    const writeStr = (offset: number, str: string) => {
        for (let i = 0; i < str.length; i++) {
            view.setUint8(offset + i, str.charCodeAt(i));
        }
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataByteLength, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true); // PCM format
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, byteRate, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitsPerSample, true);
    writeStr(36, 'data');
    view.setUint32(40, dataByteLength, true);

    return header;
}

export interface RecordingResult {
    filename: string;
    durationSec: number;
    byteLength: number;
}

export interface RecorderState {
    isRecording: boolean;
    elapsedSec: number;
    targetName: string;
}

type StateListener = (state: RecorderState) => void;
type SavedListener = (result: RecordingResult) => void;

class AudioRecorder {
    private static instance: AudioRecorder;
    private static moduleLoadPromises = new WeakMap<AudioContext, Promise<void>>();
    private static blobUrl: string | null = null;

    private isRecording = false;
    private targetName = 'doom_loop';
    private sampleRate = 48000;
    private startedAtMs = 0;
    private elapsedSec = 0;
    private chunks: ArrayBuffer[] = [];
    private totalBytes = 0;

    private workletNode: AudioWorkletNode | null = null;
    private scriptNode: ScriptProcessorNode | null = null;
    private silentSink: GainNode | null = null;
    private sourceNode: AudioNode | null = null;
    private elapsedTimer: ReturnType<typeof setInterval> | null = null;
    private mixEndHandler: (() => void) | null = null;
    private wakeLock: { release: () => Promise<void> } | null = null;

    private listeners: Set<StateListener> = new Set();
    private savedListeners: Set<SavedListener> = new Set();

    private constructor() { }

    public static getInstance(): AudioRecorder {
        if (!AudioRecorder.instance) {
            AudioRecorder.instance = new AudioRecorder();
        }
        return AudioRecorder.instance;
    }

    private static getModuleUrl(): string {
        if (!AudioRecorder.blobUrl) {
            const blob = new Blob([RECORDER_PROCESSOR_CODE], { type: 'application/javascript' });
            AudioRecorder.blobUrl = URL.createObjectURL(blob);
        }
        return AudioRecorder.blobUrl;
    }

    private static ensureWorkletModule(nativeCtx: AudioContext): Promise<void> {
        let promise = AudioRecorder.moduleLoadPromises.get(nativeCtx);
        if (!promise) {
            promise = nativeCtx.audioWorklet.addModule(AudioRecorder.getModuleUrl()).catch(err => {
                AudioRecorder.moduleLoadPromises.delete(nativeCtx);
                throw err;
            });
            AudioRecorder.moduleLoadPromises.set(nativeCtx, promise);
        }
        return promise;
    }

    public getState(): RecorderState {
        return {
            isRecording: this.isRecording,
            elapsedSec: this.elapsedSec,
            targetName: this.targetName
        };
    }

    public subscribe(listener: StateListener): () => void {
        this.listeners.add(listener);
        listener(this.getState());
        return () => {
            this.listeners.delete(listener);
        };
    }

    public onSaved(listener: SavedListener): () => void {
        this.savedListeners.add(listener);
        return () => {
            this.savedListeners.delete(listener);
        };
    }

    private emitState() {
        const snapshot = this.getState();
        this.listeners.forEach(l => l(snapshot));
    }

    private async acquireWakeLock() {
        try {
            const nav = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> } };
            if (nav.wakeLock) {
                this.wakeLock = await nav.wakeLock.request('screen');
            }
        } catch {
            // Ignore if unsupported or denied
        }
    }

    private releaseWakeLock() {
        if (this.wakeLock) {
            this.wakeLock.release().catch(() => { /* ignore */ });
            this.wakeLock = null;
        }
    }

    public async start(
        tapNode: Tone.ToneAudioNode,
        name: string,
        options: { autoStopOnMixEnd?: boolean } = {}
    ): Promise<boolean> {
        if (this.isRecording) return false;

        const nativeCtx = unwrapNativeContext(Tone.getContext());
        const nativeSource = unwrapNativeNode(tapNode);
        if (!nativeCtx || !nativeSource) {
            console.warn('[AudioRecorder] Unable to unwrap native Web Audio nodes for recording');
            return false;
        }

        this.chunks = [];
        this.totalBytes = 0;
        this.sampleRate = nativeCtx.sampleRate || 48000;
        this.targetName = name || 'doom_loop';
        this.sourceNode = nativeSource;

        const sink = nativeCtx.createGain();
        sink.gain.value = 0;
        sink.connect(nativeCtx.destination);
        this.silentSink = sink;

        const canUseWorklet =
            typeof window !== 'undefined' &&
            window.isSecureContext &&
            Boolean(nativeCtx.audioWorklet) &&
            typeof window.AudioWorkletNode === 'function';

        let attached = false;
        if (canUseWorklet) {
            try {
                await AudioRecorder.ensureWorkletModule(nativeCtx);
                const worklet = new window.AudioWorkletNode(nativeCtx, RECORDER_PROCESSOR_NAME, {
                    numberOfInputs: 1,
                    numberOfOutputs: 1,
                    outputChannelCount: [2],
                    channelCount: 2,
                    channelCountMode: 'explicit'
                });
                worklet.port.onmessage = (e) => {
                    if (e.data instanceof ArrayBuffer) {
                        this.chunks.push(e.data);
                        this.totalBytes += e.data.byteLength;
                    }
                };
                nativeSource.connect(worklet);
                worklet.connect(sink);
                this.workletNode = worklet;
                attached = true;
            } catch (err) {
                console.warn('[AudioRecorder] AudioWorklet failed, falling back to ScriptProcessorNode:', err);
            }
        }

        if (!attached) {
            const sp = nativeCtx.createScriptProcessor(CHUNK_FRAMES, 2, 2);
            sp.onaudioprocess = (e: AudioProcessingEvent) => {
                if (!this.isRecording) return;
                const inBuf = e.inputBuffer;
                const inL = inBuf.getChannelData(0);
                const inR = inBuf.numberOfChannels > 1 ? inBuf.getChannelData(1) : inL;
                const out = new Int16Array(inL.length * 2);
                for (let i = 0; i < inL.length; i++) {
                    const l = Math.max(-1, Math.min(1, inL[i]));
                    const r = Math.max(-1, Math.min(1, inR[i]));
                    out[i * 2] = l < 0 ? l * 0x8000 : l * 0x7fff;
                    out[i * 2 + 1] = r < 0 ? r * 0x8000 : r * 0x7fff;
                }
                this.chunks.push(out.buffer);
                this.totalBytes += out.buffer.byteLength;
            };
            nativeSource.connect(sp);
            sp.connect(sink);
            this.scriptNode = sp;
        }

        this.isRecording = true;
        this.startedAtMs = Date.now();
        this.elapsedSec = 0;
        this.emitState();
        void this.acquireWakeLock();

        this.elapsedTimer = setInterval(() => {
            if (!this.isRecording) return;
            this.elapsedSec = Math.floor((Date.now() - this.startedAtMs) / 1000);
            this.emitState();
        }, 500);

        if (options.autoStopOnMixEnd && typeof window !== 'undefined') {
            this.mixEndHandler = () => {
                if (this.isRecording) {
                    void this.stop();
                }
            };
            window.addEventListener('mix-ended', this.mixEndHandler);
        }

        return true;
    }

    public async stop(): Promise<RecordingResult | null> {
        if (!this.isRecording) return null;
        this.isRecording = false;

        if (this.elapsedTimer) {
            clearInterval(this.elapsedTimer);
            this.elapsedTimer = null;
        }
        if (this.mixEndHandler && typeof window !== 'undefined') {
            window.removeEventListener('mix-ended', this.mixEndHandler);
            this.mixEndHandler = null;
        }
        this.releaseWakeLock();

        if (this.workletNode) {
            const worklet = this.workletNode;
            this.workletNode = null;
            // Flush the final partial chunk from the worklet before disconnecting
            await new Promise<void>((resolve) => {
                const prevHandler = worklet.port.onmessage;
                const timeout = setTimeout(resolve, 150);
                worklet.port.onmessage = (e) => {
                    if (e.data === 'flushed') {
                        clearTimeout(timeout);
                        resolve();
                    } else if (prevHandler) {
                        prevHandler.call(worklet.port, e);
                    }
                };
                try {
                    worklet.port.postMessage('stop');
                } catch {
                    clearTimeout(timeout);
                    resolve();
                }
            });
            try { this.sourceNode?.disconnect(worklet); } catch { /* ignore */ }
            try { worklet.disconnect(); } catch { /* ignore */ }
        }

        if (this.scriptNode) {
            const sp = this.scriptNode;
            this.scriptNode = null;
            sp.onaudioprocess = null;
            try { this.sourceNode?.disconnect(sp); } catch { /* ignore */ }
            try { sp.disconnect(); } catch { /* ignore */ }
        }

        if (this.silentSink) {
            try { this.silentSink.disconnect(); } catch { /* ignore */ }
            this.silentSink = null;
        }
        this.sourceNode = null;

        const chunks = this.chunks;
        const dataBytes = this.totalBytes;
        const sampleRate = this.sampleRate;
        const name = this.targetName;
        this.chunks = [];
        this.totalBytes = 0;
        this.elapsedSec = 0;
        this.emitState();

        if (dataBytes === 0) return null;

        const header = buildWavHeader(dataBytes, sampleRate, 2, 16);
        const blob = new Blob([header, ...chunks], { type: 'audio/wav' });
        const safeName = name.replace(/[^a-z0-9]/gi, '_').replace(/_+/g, '_').replace(/^_|_$/g, '').toLowerCase() || 'doom_loop';
        const filename = `${safeName}.wav`;

        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);

        const durationSec = dataBytes / (sampleRate * 4); // 2 channels * 2 bytes/sample
        const result: RecordingResult = {
            filename,
            durationSec,
            byteLength: blob.size
        };
        this.savedListeners.forEach(l => l(result));
        return result;
    }
}

export const audioRecorder = AudioRecorder.getInstance();
