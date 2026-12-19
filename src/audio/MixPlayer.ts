import { audioManager } from './AudioManager';
import { AudioEngine } from './AudioEngine';
import type { MixState, TrackState, MixItem, SoundGroupState, SoundState } from '../types';
import { getTrackGranulatorParams, getMaxCrossFadeMinutes } from '../types';
import * as Tone from 'tone';

export interface MixScheduleItem {
    mixItemId: string;
    trackId: string;
    startTime: number; // in seconds
    endTime: number; // in seconds
    fadeInDuration: number; // in seconds
    fadeOutDuration: number; // in seconds
    fadeState: 'idle' | 'starting' | 'fadingIn' | 'playing' | 'fadingOut' | 'done';
}

type GroupSchedulePhase = 'before' | 'fadingIn' | 'playing' | 'fadingOut' | 'after' | 'disabled';

interface GroupTimingWindow {
    valid: boolean;
    startSec: number;
    endSec: number;
    fadeInSec: number;
    fadeOutSec: number;
    fadeOutEndSec: number;
}

function getGroupTimingWindow(group: SoundGroupState, trackLengthSec: number): GroupTimingWindow {
    if (trackLengthSec <= 0) {
        return { valid: false, startSec: 0, endSec: 0, fadeInSec: 0, fadeOutSec: 0, fadeOutEndSec: 0 };
    }
    const startPct = Math.max(0, Math.min(1, group.startDelay ?? 0));
    const endPct = Math.max(0, Math.min(1, group.endPadding ?? 0));
    const fadeSec = Math.max(0, group.fadeDuration ?? 0);

    const startSec = startPct * trackLengthSec;
    const endSec = (1 - endPct) * trackLengthSec;
    const activeDuration = endSec - startSec;

    if (activeDuration <= 0.001) {
        return { valid: false, startSec, endSec, fadeInSec: 0, fadeOutSec: 0, fadeOutEndSec: endSec };
    }

    // Skip fade-in when Start = 0%, skip fade-out when End = 0%
    const fadeInSec = startPct > 0 ? Math.min(fadeSec, activeDuration) : 0;
    const remainingAfterEnd = Math.max(0, trackLengthSec - endSec);
    const fadeOutSec = endPct > 0 ? Math.min(fadeSec, remainingAfterEnd) : 0;
    const fadeOutEndSec = endSec + fadeOutSec;

    return {
        valid: true,
        startSec,
        endSec,
        fadeInSec,
        fadeOutSec,
        fadeOutEndSec
    };
}

function evaluateGroupPhase(win: GroupTimingWindow, timeInItem: number): GroupSchedulePhase {
    if (!win.valid) return 'disabled';
    if (timeInItem < win.startSec) return 'before';
    if (win.fadeInSec > 0 && timeInItem < win.startSec + win.fadeInSec) return 'fadingIn';
    if (timeInItem < win.endSec) return 'playing';
    if (win.fadeOutSec > 0 && timeInItem < win.fadeOutEndSec) return 'fadingOut';
    return 'after';
}

function isGroupAudiblePhase(phase: GroupSchedulePhase | undefined): boolean {
    return phase === undefined || phase === 'fadingIn' || phase === 'playing' || phase === 'fadingOut';
}

function isGroupEligiblePhase(phase: GroupSchedulePhase | undefined): boolean {
    return phase === undefined || phase === 'fadingIn' || phase === 'playing';
}

function shuffleArray<T>(array: T[]): T[] {
    const arr = [...array];
    for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
}

export class MixPlayer {
    private static instance: MixPlayer;

    private mix: MixState | null = null;
    private tracks: Map<string, TrackState> = new Map();
    private schedule: MixScheduleItem[] = [];
    private shuffledItems: MixItem[] = [];
    private _mixDuration = 0; // in seconds

    private isPlaying = false;
    private lastTickTime = 0;
    private _currentTime = 0; // in seconds
    private timerId: any = null;
    private ignoredOverlapItems = new Set<string>();
    public pendingSeekItemId: string | null = null;
    private pausedItemIds = new Set<string>();
    private trackRunners: Map<string, {
        isSolo: boolean;
        soloTimer: ReturnType<typeof setTimeout> | null;
        sync: () => void;
        setupListeners: () => void;
        updateGroupTiming: (timeInItem: number, trackLengthSec: number, forceResync?: boolean) => void;
    }> = new Map();

    private constructor() { }

    public static getInstance(): MixPlayer {
        if (!MixPlayer.instance) {
            MixPlayer.instance = new MixPlayer();
        }
        return MixPlayer.instance;
    }

    public get currentTime(): number {
        return this._currentTime;
    }

    public get currentMixId(): string | null {
        return this.mix?.id || null;
    }

    public get mixDurationSec(): number {
        return this._mixDuration;
    }

    public get selectedMixItems(): MixItem[] {
        return this.shuffledItems;
    }

    private getEffectiveStopAfter(mix: MixState): number {
        const isStopAfterActive = mix.shuffle && !mix.repeat;
        const maxTracks = Math.max(1, mix.items.length);
        if (!isStopAfterActive || mix.stopAfter === undefined) {
            return maxTracks;
        }
        return Math.min(Math.max(1, mix.stopAfter), maxTracks);
    }

    public regenerateSelection() {
        if (!this.mix || this.mix.items.length === 0) {
            this.shuffledItems = [];
            this.calculateSchedule();
            return;
        }

        const isStopAfterActive = this.mix.shuffle && !this.mix.repeat;
        const stopAfter = this.getEffectiveStopAfter(this.mix);

        if (this.mix.shuffle) {
            const shuffled = shuffleArray(this.mix.items);
            this.shuffledItems = isStopAfterActive ? shuffled.slice(0, stopAfter) : shuffled;
        } else {
            this.shuffledItems = [...this.mix.items];
        }
        this.calculateSchedule();
        this._currentTime = 0;
        window.dispatchEvent(new CustomEvent('mix-selection-changed', { detail: { mixId: this.mix.id } }));
    }

    public loadMix(mix: MixState, tracks: TrackState[]) {
        this.stop();
        this.mix = mix;
        this._currentTime = 0;
        const mixTrackIds = new Set(mix.items.map(i => i.trackId));
        this.tracks.clear();
        for (const t of tracks) {
            // Preserve first-match precedence (matching savedTracks.find(...) || communityTracks.find(...) elsewhere)
            if (this.tracks.has(t.id)) continue;
            this.tracks.set(t.id, t);
            // Pre-generate and cache reverb IR buffers only for tracks in this mix
            // so crossfades never pay IR generation cost and large libraries never thrash the LRU cache.
            if (mixTrackIds.has(t.id)) {
                AudioEngine.getOrGenerateReverbBuffer(t.reverbDecay ?? 4, t.reverbPreDelay ?? 0.01);
            }
        }
        this.regenerateSelection();
    }

    public updateMix(mix: MixState, tracks: TrackState[]) {
        if (!this.mix || this.mix.id !== mix.id) {
            this.loadMix(mix, tracks);
            return;
        }

        const oldSchedule = new Map<string, MixScheduleItem>();
        let targetFollowItem: MixScheduleItem | null = null;
        for (const item of this.schedule) {
            oldSchedule.set(item.mixItemId, item);
            if (this._currentTime >= item.startTime && this._currentTime < item.endTime) {
                if (!targetFollowItem || item.startTime > targetFollowItem.startTime) {
                    targetFollowItem = item;
                }
            }
        }
        const oldTimeInItem = targetFollowItem ? this._currentTime - targetFollowItem.startTime : 0;

        const shuffleTurnedOn = mix.shuffle && !this.mix.shuffle;
        const shuffleTurnedOff = !mix.shuffle && this.mix.shuffle;
        const isStopAfterActive = mix.shuffle && !mix.repeat;
        const newStopAfter = this.getEffectiveStopAfter(mix);

        this.mix = mix;
        const mixTrackIds = new Set(mix.items.map(i => i.trackId));
        this.tracks.clear();
        for (const t of tracks) {
            // Preserve first-match precedence (matching savedTracks.find(...) || communityTracks.find(...) elsewhere)
            if (this.tracks.has(t.id)) continue;
            this.tracks.set(t.id, t);
            // Pre-generate and cache reverb IR buffers only for tracks in this mix
            // so crossfades never pay IR generation cost and large libraries never thrash the LRU cache.
            if (mixTrackIds.has(t.id)) {
                AudioEngine.getOrGenerateReverbBuffer(t.reverbDecay ?? 4, t.reverbPreDelay ?? 0.01);
            }
        }

        if (!this.isPlaying) {
            this.regenerateSelection();
            return;
        }

        if (shuffleTurnedOff) {
            this.shuffledItems = [...this.mix.items];
        } else if (shuffleTurnedOn) {
            const shuffled = shuffleArray(this.mix.items);
            this.shuffledItems = isStopAfterActive ? shuffled.slice(0, newStopAfter) : shuffled;
        } else if (this.mix.shuffle) {
            const newIds = new Set(this.mix.items.map(i => i.id));
            let newShuffled = this.shuffledItems.filter(i => newIds.has(i.id));

            if (isStopAfterActive) {
                if (newShuffled.length > newStopAfter) {
                    if (targetFollowItem && newShuffled.some(i => i.id === targetFollowItem!.mixItemId)) {
                        const targetIdx = newShuffled.findIndex(i => i.id === targetFollowItem!.mixItemId);
                        if (targetIdx >= newStopAfter) {
                            const item = newShuffled[targetIdx];
                            newShuffled.splice(targetIdx, 1);
                            newShuffled.splice(newStopAfter - 1, 0, item);
                        }
                    }
                    newShuffled = newShuffled.slice(0, newStopAfter);
                } else if (newShuffled.length < newStopAfter) {
                    const currentIds = new Set(newShuffled.map(i => i.id));
                    const available = shuffleArray(this.mix.items.filter(i => !currentIds.has(i.id)));
                    newShuffled = [...newShuffled, ...available.slice(0, newStopAfter - newShuffled.length)];
                }
            } else {
                const currentIds = new Set(newShuffled.map(i => i.id));
                const addedItems = this.mix.items.filter(i => !currentIds.has(i.id));
                for (const item of addedItems) {
                    const insertIdx = Math.floor(Math.random() * (newShuffled.length + 1));
                    newShuffled.splice(insertIdx, 0, item);
                }
            }
            this.shuffledItems = newShuffled;
        } else {
            this.shuffledItems = [...this.mix.items];
        }

        this.calculateSchedule();

        if (targetFollowItem) {
            const newItem = this.schedule.find(i => i.mixItemId === targetFollowItem!.mixItemId);
            if (newItem) {
                // Warp global time to maintain exact position inside the followed track
                this._currentTime = newItem.startTime + oldTimeInItem;
            }
        }

        const currentItemIds = new Set(this.schedule.map(i => i.mixItemId));
        for (const [id, oldItem] of oldSchedule.entries()) {
            if (!currentItemIds.has(id)) {
                if (oldItem.fadeState !== 'idle' && oldItem.fadeState !== 'done') {
                    this.stopTrackSync(oldItem);
                }
            }
        }

        this.ignoredOverlapItems.clear();

        for (const item of this.schedule) {
            const oldItem = oldSchedule.get(item.mixItemId);
            if (oldItem && oldItem.fadeState !== 'idle' && oldItem.fadeState !== 'done') {
                // By marking it 'starting', the next tick will recalculate 
                // the crossfade ramps without calling startTrackSync() again.
                item.fadeState = 'starting';
                const runner = this.trackRunners.get(item.mixItemId);
                if (runner) {
                    const timeInItem = Math.max(0, this._currentTime - item.startTime);
                    runner.updateGroupTiming(timeInItem, Math.max(0, item.endTime - item.startTime), true);
                }
            }
        }
        window.dispatchEvent(new CustomEvent('mix-selection-changed', { detail: { mixId: this.mix.id } }));
    }

    private calculateSchedule() {
        if (!this.mix || this.mix.items.length === 0 || this.shuffledItems.length === 0) {
            this.schedule = [];
            this._mixDuration = 0;
            return;
        }

        const N_full = this.mix.items.length;
        const totalLengthSec = this.mix.lengthMinutes * 60;
        const maxCrossfadeSec = getMaxCrossFadeMinutes(this.mix) * 60;
        const crossfadeSec = Math.min(this.mix.crossFadeMinutes * 60, maxCrossfadeSec);

        const allWeights = this.mix.items.map(item => item.weight || 1);
        const totalWeight = allWeights.reduce((a, b) => a + b, 0);
        const totalTargetDuration = totalLengthSec + (N_full > 1 ? (N_full - 1) * crossfadeSec : 0);

        let currentStartTime = 0;
        const K = this.shuffledItems.length;

        this.schedule = this.shuffledItems.map((item, index) => {
            const weight = item.weight || 1;
            const itemLengthSec = (weight / totalWeight) * totalTargetDuration;

            const startTime = currentStartTime;
            const endTime = startTime + itemLengthSec;
            currentStartTime = endTime - crossfadeSec;

            // First item fade in = mix fade in, otherwise crossfade
            const fadeInDuration = index === 0 ? this.mix!.fadeInMinutes * 60 : crossfadeSec;

            // Last item fade out = mix fade out, otherwise crossfade
            const fadeOutDuration = index === K - 1 ? this.mix!.fadeOutMinutes * 60 : crossfadeSec;

            return {
                mixItemId: item.id,
                trackId: item.trackId,
                startTime: startTime,
                endTime: endTime,
                fadeInDuration: Math.min(itemLengthSec / 2, fadeInDuration),
                fadeOutDuration: Math.min(itemLengthSec / 2, fadeOutDuration),
                fadeState: 'idle'
            };
        });

        const lastItem = this.schedule[this.schedule.length - 1];
        this._mixDuration = lastItem ? lastItem.endTime : 0;
    }

    public play() {
        if (this.isPlaying || !this.mix) return;
        if (this._currentTime === 0 && !this.pendingSeekItemId) {
            this.regenerateSelection();
        }
        this.isPlaying = true;
        this.lastTickTime = Tone.immediate();
        this.tick();
    }

    public pause() {
        const wasPlaying = this.isPlaying;
        if (wasPlaying) this.pausedItemIds.clear();
        this.isPlaying = false;
        if (this.timerId !== null) {
            clearTimeout(this.timerId);
            this.timerId = null;
        }

        // Stop all currently playing items to pause audio
        for (const item of this.schedule) {
            if (item.fadeState !== 'idle' && item.fadeState !== 'done') {
                if (wasPlaying) this.pausedItemIds.add(item.mixItemId);
                this.stopTrackSync(item);
                item.fadeState = 'idle'; // force it to re-evaluate on resume
            }
        }
        this.clearAllTrackRunners();
        this.cleanupUnusedEngines();
    }

    public stop() {
        this.pause();
        this._currentTime = 0;
        this.pausedItemIds.clear();
        this.schedule.forEach(item => item.fadeState = 'idle');
    }

    /** True if the mix is paused part-way through this item (so play should resume it). */
    public isTrackPaused(mixItemId: string): boolean {
        return !this.isPlaying && this.pausedItemIds.has(mixItemId);
    }

    public seekToItem(mixItemId: string) {
        if (!this.mix) return;
        let targetIndex = this.schedule.findIndex(i => i.mixItemId === mixItemId);
        if (targetIndex === -1) {
            const item = this.mix.items.find(i => i.id === mixItemId);
            if (item) {
                const isStopAfterActive = this.mix.shuffle && !this.mix.repeat;
                const stopAfter = this.getEffectiveStopAfter(this.mix);
                const remaining = shuffleArray(this.mix.items.filter(i => i.id !== item.id));
                this.shuffledItems = isStopAfterActive
                    ? [item, ...remaining.slice(0, Math.max(0, stopAfter - 1))]
                    : [item, ...remaining];
                this.calculateSchedule();
                window.dispatchEvent(new CustomEvent('mix-selection-changed', { detail: { mixId: this.mix.id } }));
                targetIndex = this.schedule.findIndex(i => i.mixItemId === mixItemId);
            }
        }
        if (targetIndex !== -1) {
            const item = this.schedule[targetIndex];

            this.ignoredOverlapItems.clear();
            this.pausedItemIds.clear();

            this.schedule.forEach((i) => {
                if (i.fadeState !== 'idle' && i.fadeState !== 'done') {
                    audioManager.setTrackVolume(i.mixItemId, 0);
                    this.stopTrackSync(i);
                    i.fadeState = 'idle';
                }
            });
            // Dispose old tracks' engines and TrackBuses (ConvolverNodes + Granulators)
            // BEFORE allocating the new track so the audio render thread is never overloaded.
            this.cleanupUnusedEngines(true);

            // Suppress any other track whose schedule window overlaps our seek point
            // so tick() never resurrects a previous track during a manual switch.
            this._currentTime = item.startTime;
            for (const other of this.schedule) {
                if (other.mixItemId !== item.mixItemId && this._currentTime >= other.startTime && this._currentTime < other.endTime) {
                    this.ignoredOverlapItems.add(other.mixItemId);
                }
            }

            // Flag the sought track so it doesn't fade-in artificially
            item.fadeState = 'playing';
            this.startTrackSync(item);
            audioManager.setTrackVolume(item.mixItemId, 1);

            // Next tick will continue the audio sync natively
        }
    }

    // Current playback position, extrapolated between 100ms ticks for smooth UI updates.
    private get livePosition(): number {
        if (!this.isPlaying) return this._currentTime;
        return this._currentTime + Math.max(0, Tone.immediate() - this.lastTickTime);
    }

    /** Fraction (0-1) of the way through the whole mix. */
    public getMixProgress(): number {
        if (!this.mix) return 0;
        const total = this._mixDuration;
        if (total <= 0) return 0;
        return Math.min(1, Math.max(0, this.livePosition / total));
    }

    /** Fraction (0-1) of the way through a given mix item. */
    public getItemProgress(mixItemId: string): number {
        const item = this.schedule.find(i => i.mixItemId === mixItemId);
        if (!item) return 0;
        const len = item.endTime - item.startTime;
        if (len <= 0) return 0;
        return Math.min(1, Math.max(0, (this.livePosition - item.startTime) / len));
    }

    public isTrackPlaying(mixItemId: string): boolean {
        if (!this.isPlaying) return false;
        const item = this.schedule.find(i => i.mixItemId === mixItemId);
        if (!item) return false;

        return item.fadeState !== 'idle' && item.fadeState !== 'done';
    }

    private tick = () => {
        if (!this.isPlaying || !this.mix) return;

        const now = Tone.immediate();
        const deltaSec = Math.max(0, now - this.lastTickTime);
        this.lastTickTime = now;

        this._currentTime += deltaSec;

        // Loop repeat logic
        const totalLengthSec = this._mixDuration;
        if (this._currentTime >= totalLengthSec) {
            if (this.mix.repeat) {
                this._currentTime = 0;
                window.dispatchEvent(new CustomEvent('mix-repeat', { detail: { mixId: this.mix.id } }));
                this.ignoredOverlapItems.clear();
                this.schedule.forEach(item => {
                    if (item.fadeState !== 'idle' && item.fadeState !== 'done') {
                        this.stopTrackSync(item);
                    }
                    item.fadeState = 'idle';
                });
                if (this.mix.shuffle) {
                    this.regenerateSelection();
                } else {
                    this.calculateSchedule();
                }
            } else {
                this.stop();
                window.dispatchEvent(new CustomEvent('mix-ended', { detail: { mixId: this.mix.id } }));
                return;
            }
        }

        // Evaluate schedule
        for (const item of this.schedule) {
            if (this._currentTime >= item.startTime && this._currentTime < item.endTime) {
                if (this.ignoredOverlapItems.has(item.mixItemId)) {
                    continue; // Skip playing this item because it was suppressed by a seek
                }

                // It should be playing
                const timeInItem = this._currentTime - item.startTime;

                if (item.fadeState === 'idle' || item.fadeState === 'done') {
                    // CRITICAL FIX: If we are starting playback and we land smack in the middle 
                    // of a track's fade-out window, but we *didn't* play the track before this, 
                    // we should NOT play it at all. It's a dead overlap.
                    // Checked BEFORE starting so we never build (and immediately discard) a full set
                    // of audio engines for it, which is very expensive when switching tracks quickly.
                    if (timeInItem > item.fadeInDuration && (item.endTime - this._currentTime <= item.fadeOutDuration)) {
                        item.fadeState = 'done';
                        continue;
                    }

                    // Start it
                    this.startTrackSync(item);

                    // If we just jumped into the middle of a track's normal playtime, 
                    // skip the fade-in and go straight to full volume.
                    if (timeInItem >= item.fadeInDuration && (item.endTime - this._currentTime > item.fadeOutDuration)) {
                        audioManager.setTrackVolume(item.mixItemId, 1);
                        item.fadeState = 'playing';
                    } else {
                        item.fadeState = 'starting';
                    }
                }

                if (timeInItem < item.fadeInDuration && item.fadeState === 'starting') {
                    // Apply fade in over the required duration
                    const remainingFadeIn = item.fadeInDuration - timeInItem;
                    audioManager.fadeTrack(item.mixItemId, 1, remainingFadeIn);
                    item.fadeState = 'fadingIn';
                } else if (timeInItem >= item.fadeInDuration && item.fadeState === 'fadingIn') {
                    // Fade-in just completed
                    const remainingTime = item.endTime - this._currentTime;
                    if (remainingTime <= item.fadeOutDuration) {
                        // Fade regions overlap: immediately start fade out
                        audioManager.fadeTrack(item.mixItemId, 0, remainingTime);
                        item.fadeState = 'fadingOut';
                    } else {
                        audioManager.fadeTrack(item.mixItemId, 1, 0.1);
                        item.fadeState = 'playing';
                    }
                } else if (item.endTime - this._currentTime <= item.fadeOutDuration && item.fadeState !== 'fadingOut' && item.fadeState !== 'fadingIn') {
                    // Start fade out (only if not still fading in)
                    const remainingFadeOut = item.endTime - this._currentTime;
                    audioManager.fadeTrack(item.mixItemId, 0, remainingFadeOut);
                    item.fadeState = 'fadingOut';
                } else if (timeInItem >= item.fadeInDuration && (item.endTime - this._currentTime > item.fadeOutDuration) && item.fadeState === 'starting') {
                    // Make sure it's full volume if we are past fade in
                    audioManager.fadeTrack(item.mixItemId, 1, 0.1);
                    item.fadeState = 'playing';
                }

                const runner = this.trackRunners.get(item.mixItemId);
                if (runner) {
                    runner.updateGroupTiming(timeInItem, Math.max(0, item.endTime - item.startTime));
                }
            } else {
                // Should not be playing
                if (item.fadeState !== 'idle' && item.fadeState !== 'done') {
                    audioManager.setTrackVolume(item.mixItemId, 0);
                    this.stopTrackSync(item);
                    item.fadeState = 'done';
                    this.cleanupUnusedEngines();
                }
            }
        }

        this.updateSoloStates();

        this.timerId = setTimeout(this.tick, 100);
    }

    private isItemSolo(mixItemId: string): boolean {
        for (const other of this.schedule) {
            if (other.mixItemId !== mixItemId && other.fadeState !== 'idle' && other.fadeState !== 'done') {
                return false;
            }
        }
        return true;
    }

    private clearAllTrackRunners() {
        for (const runner of this.trackRunners.values()) {
            if (runner.soloTimer) {
                clearTimeout(runner.soloTimer);
                runner.soloTimer = null;
            }
        }
        this.trackRunners.clear();
    }

    private updateSoloStates() {
        let activeCount = 0;
        for (const item of this.schedule) {
            if (item.fadeState !== 'idle' && item.fadeState !== 'done') {
                activeCount++;
            }
        }
        const nowSolo = activeCount <= 1;

        for (const [mixItemId, runner] of this.trackRunners.entries()) {
            if (runner.isSolo && !nowSolo) {
                // Another track just entered a crossfade: immediately put skipCrossfades
                // sounds on standby so they stop scheduling new notes (letting tails decay).
                if (runner.soloTimer) {
                    clearTimeout(runner.soloTimer);
                    runner.soloTimer = null;
                }
                runner.isSolo = false;
                runner.sync();
            } else if (!runner.isSolo && nowSolo) {
                // Outgoing track finished & was cleaned up: wait 250ms before starting
                // skipCrossfades sounds so disposal and instantiation don't land on the same tick.
                if (!runner.soloTimer) {
                    runner.soloTimer = setTimeout(() => {
                        runner.soloTimer = null;
                        const current = this.trackRunners.get(mixItemId);
                        if (!current || !this.isPlaying || !this.isItemSolo(mixItemId)) return;
                        current.isSolo = true;
                        current.sync();
                        current.setupListeners();
                    }, 250);
                }
            }
        }
    }

    // Muted sounds are inaudible in a mix, but a running AudioEngine still costs full
    // CPU (synth voices, reverb convolver, etc.). During a crossfade two tracks run at
    // once, so a duplicated track with muted copies of heavy sounds could overload the
    // audio render thread and stall playback. Only instantiate engines for audible sounds.
    private getAudibleSounds(track: TrackState) {
        return track.sounds.filter(sound => !sound.isMuted);
    }

    private startTrackSync(item: MixScheduleItem) {
        const track = this.tracks.get(item.trackId);
        if (!track) return;
        // Configure reverb FIRST so getTrackBus creates the TrackBus with the track's
        // exact reverb parameters (avoiding a default 4s build followed by a mid-fade swap).
        audioManager.setTrackReverb({
            decay: track.reverbDecay ?? 4,
            preDelay: track.reverbPreDelay ?? 0.01,
            lowCut: track.reverbLowCut ?? 20,
            highCut: track.reverbHighCut ?? 20000
        }, item.mixItemId);
        // Reset track channel volume before starting sounds so they don't blare at previous volume
        audioManager.setTrackVolume(item.mixItemId, 0);
        audioManager.setTrackGain(track.gain ?? 0, item.mixItemId);
        audioManager.setTrackTranspose(track.transpose ?? 0, item.mixItemId);
        audioManager.setTrackSpatialize(track.spatialize ?? track.stereoWidth ?? 1, item.mixItemId);
        audioManager.setTrackGlue(track.glue ?? 0, item.mixItemId);
        audioManager.setTrackDrift(track.drift ?? 0, item.mixItemId);
        audioManager.setTrackFog(track.fog ?? 0, item.mixItemId);
        audioManager.setTrackFripp(track.fripp ?? 0, item.mixItemId);
        audioManager.setTrackGranulator(getTrackGranulatorParams(track), item.mixItemId);
        const groupChosen = new Map<string, string>();
        const groupPhases = new Map<string, GroupSchedulePhase>();
        const soundGroups = track.soundGroups || [];
        const groupMap = new Map(soundGroups.map(g => [g.id, g]));

        const initialTimeInItem = Math.max(0, this._currentTime - item.startTime);
        const initialTrackLengthSec = Math.max(0, item.endTime - item.startTime);

        for (const group of soundGroups) {
            if (group.isMuted) continue;
            const win = getGroupTimingWindow(group, initialTrackLengthSec);
            const phase = evaluateGroupPhase(win, initialTimeInItem);
            groupPhases.set(group.id, phase);
            if (phase === 'before' || phase === 'disabled' || phase === 'after') {
                audioManager.setGroupGain(item.mixItemId, group.id, 0, 0);
            } else if (phase === 'fadingIn') {
                const elapsed = Math.max(0, initialTimeInItem - win.startSec);
                const startGain = win.fadeInSec > 0 ? Math.min(1, elapsed / win.fadeInSec) : 1;
                const remaining = Math.max(0.02, win.startSec + win.fadeInSec - initialTimeInItem);
                audioManager.setGroupGain(item.mixItemId, group.id, 1, remaining, startGain);
            } else if (phase === 'playing') {
                audioManager.setGroupGain(item.mixItemId, group.id, 1, 0);
            } else if (phase === 'fadingOut') {
                const elapsed = Math.max(0, initialTimeInItem - win.endSec);
                const startGain = win.fadeOutSec > 0 ? Math.max(0, 1 - elapsed / win.fadeOutSec) : 0;
                const remaining = Math.max(0.02, win.fadeOutEndSec - initialTimeInItem);
                audioManager.setGroupGain(item.mixItemId, group.id, 0, remaining, startGain);
            }
        }

        const trackGroupPlayMode = track.groupPlayMode ?? 'all';
        const trackGroupSwitchProb = track.groupSwitchProbability ?? 0;
        const getEligibleTrackGroups = () => soundGroups.filter(
            g => !g.isMuted && isGroupEligiblePhase(groupPhases.get(g.id))
        );
        const eligibleTrackGroups = getEligibleTrackGroups();
        let chosenTrackGroupId: string | null = null;
        if (trackGroupPlayMode !== 'all' && eligibleTrackGroups.length > 0) {
            chosenTrackGroupId = trackGroupPlayMode === 'sequence'
                ? eligibleTrackGroups[0].id
                : eligibleTrackGroups[Math.floor(Math.random() * eligibleTrackGroups.length)].id;
        }

        for (const group of soundGroups) {
            if (group.isMuted) continue;
            if (group.playMode === 'all') continue;
            const groupSounds = track.sounds.filter(s => s.groupId === group.id && !s.isMuted);
            if (groupSounds.length > 0) {
                const chosen = group.playMode === 'sequence'
                    ? groupSounds[0]
                    : groupSounds[Math.floor(Math.random() * groupSounds.length)];
                groupChosen.set(group.id, chosen.id);
            }
        }

        const existingRunner = this.trackRunners.get(item.mixItemId);
        if (existingRunner?.soloTimer) {
            clearTimeout(existingRunner.soloTimer);
        }

        const runner = {
            isSolo: this.isItemSolo(item.mixItemId),
            soloTimer: null as ReturnType<typeof setTimeout> | null,
            sync: () => { /* populated below */ },
            setupListeners: () => { /* populated below */ },
            updateGroupTiming: (() => { /* populated below */ }) as (timeInItem: number, trackLengthSec: number, forceResync?: boolean) => void
        };

        const syncTrackSounds = () => {
            this.getAudibleSounds(track).forEach(sound => {
                let isGroupMuted = false;
                let isGroupStandby = false;
                if (sound.groupId) {
                    const group = groupMap.get(sound.groupId);
                    if (!group || group.isMuted) {
                        isGroupMuted = true;
                    } else if (!isGroupAudiblePhase(groupPhases.get(sound.groupId))) {
                        isGroupStandby = true;
                    } else if (trackGroupPlayMode !== 'all' && (!chosenTrackGroupId || chosenTrackGroupId !== sound.groupId)) {
                        isGroupStandby = true;
                    } else if (group.playMode !== 'all' && groupChosen.get(sound.groupId) !== sound.id) {
                        isGroupStandby = true;
                    }
                }
                const isCrossfadeHold = Boolean(sound.skipCrossfades && !runner.isSolo);
                const effectiveSound = isGroupMuted ? { ...sound, isMuted: true } : sound;
                audioManager.syncSoundState(effectiveSound, true, item.mixItemId, isGroupStandby || isCrossfadeHold);
            });
        };

        const setupGroupSwitch = (group: SoundGroupState, activeSoundId: string) => {
            const switchProb = group.switchProbability ?? 0;
            if (switchProb <= 0) return;
            audioManager.setOnSequenceEnd(activeSoundId, () => {
                if (Math.random() >= switchProb) return;
                const eligible = track.sounds.filter(s => s.groupId === group.id && !s.isMuted);
                if (eligible.length <= 1) return;
                let newChosen: SoundState;
                if (group.playMode === 'sequence') {
                    const currentIndex = eligible.findIndex(s => s.id === activeSoundId);
                    const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % eligible.length;
                    newChosen = eligible[nextIndex];
                } else {
                    const otherSounds = eligible.filter(s => s.id !== activeSoundId);
                    const candidates = otherSounds.length > 0 ? otherSounds : eligible;
                    newChosen = candidates[Math.floor(Math.random() * candidates.length)];
                }
                groupChosen.set(group.id, newChosen.id);
                syncTrackSounds();
                setupGroupSwitch(group, newChosen.id);
            }, item.mixItemId);
        };

        syncTrackSounds();

        const setupTrackGroupListeners = () => {
            if (trackGroupPlayMode === 'all') {
                for (const group of soundGroups) {
                    if (group.isMuted || group.playMode === 'all') continue;
                    const activeId = groupChosen.get(group.id);
                    if (activeId) setupGroupSwitch(group, activeId);
                }
            } else if (chosenTrackGroupId) {
                const activeGroup = groupMap.get(chosenTrackGroupId);
                if (activeGroup && !activeGroup.isMuted) {
                    const groupSounds = track.sounds.filter(s => s.groupId === chosenTrackGroupId && !s.isMuted);
                    if (groupSounds.length > 0) {
                        let longestSound = groupSounds[0];
                        for (const s of groupSounds) {
                            if ((s.seqLengthRate ?? 0) > (longestSound.seqLengthRate ?? 0)) {
                                longestSound = s;
                            }
                        }

                        const switchTrackGroup = (): boolean => {
                            if (trackGroupSwitchProb <= 0 || Math.random() >= trackGroupSwitchProb) return false;
                            const eligible = getEligibleTrackGroups();
                            if (eligible.length <= 1) return false;
                            let nextGroup: SoundGroupState;
                            if (trackGroupPlayMode === 'sequence') {
                                const currIdx = eligible.findIndex(g => g.id === chosenTrackGroupId);
                                const nextIdx = currIdx === -1 ? 0 : (currIdx + 1) % eligible.length;
                                nextGroup = eligible[nextIdx];
                            } else {
                                const otherGroups = eligible.filter(g => g.id !== chosenTrackGroupId);
                                const candidates = otherGroups.length > 0 ? otherGroups : eligible;
                                nextGroup = candidates[Math.floor(Math.random() * candidates.length)];
                            }
                            chosenTrackGroupId = nextGroup.id;
                            syncTrackSounds();
                            setupTrackGroupListeners();
                            return true;
                        };

                        if (activeGroup.playMode === 'all') {
                            audioManager.setOnSequenceEnd(longestSound.id, () => {
                                switchTrackGroup();
                            }, item.mixItemId);
                        } else {
                            const activeSoundId = groupChosen.get(chosenTrackGroupId) || longestSound.id;
                            audioManager.setOnSequenceEnd(activeSoundId, () => {
                                const didSwitch = switchTrackGroup();
                                if (!didSwitch) {
                                    const switchProb = activeGroup.switchProbability ?? 0;
                                    if (switchProb > 0 && Math.random() < switchProb) {
                                        const eligibleSounds = track.sounds.filter(s => s.groupId === activeGroup.id && !s.isMuted);
                                        if (eligibleSounds.length > 1) {
                                            let newChosen: SoundState;
                                            if (activeGroup.playMode === 'sequence') {
                                                const currIdx = eligibleSounds.findIndex(s => s.id === activeSoundId);
                                                const nextIdx = currIdx === -1 ? 0 : (currIdx + 1) % eligibleSounds.length;
                                                newChosen = eligibleSounds[nextIdx];
                                            } else {
                                                const otherSounds = eligibleSounds.filter(s => s.id !== activeSoundId);
                                                const candidates = otherSounds.length > 0 ? otherSounds : eligibleSounds;
                                                newChosen = candidates[Math.floor(Math.random() * candidates.length)];
                                            }
                                            groupChosen.set(activeGroup.id, newChosen.id);
                                            syncTrackSounds();
                                            setupTrackGroupListeners();
                                        }
                                    }
                                }
                            }, item.mixItemId);
                        }
                    }
                }
            }
        };

        const updateGroupTiming = (timeInItem: number, trackLengthSec: number, forceResync = false) => {
            const latestTrack = this.tracks.get(item.trackId) ?? track;
            const latestGroups = latestTrack.soundGroups || [];
            let needsSync = false;

            for (const group of latestGroups) {
                groupMap.set(group.id, group);
                if (group.isMuted) continue;
                const win = getGroupTimingWindow(group, trackLengthSec);
                const nextPhase = evaluateGroupPhase(win, timeInItem);
                const prevPhase = groupPhases.get(group.id);

                if (nextPhase !== prevPhase || forceResync) {
                    groupPhases.set(group.id, nextPhase);
                    const wasAudible = isGroupAudiblePhase(prevPhase);
                    const nowAudible = isGroupAudiblePhase(nextPhase);

                    if (nextPhase === 'before' || nextPhase === 'disabled') {
                        audioManager.setGroupGain(item.mixItemId, group.id, 0, 0);
                    } else if (nextPhase === 'fadingIn') {
                        const elapsed = Math.max(0, timeInItem - win.startSec);
                        const startGain = win.fadeInSec > 0 ? Math.min(1, elapsed / win.fadeInSec) : 1;
                        const remaining = Math.max(0.02, win.startSec + win.fadeInSec - timeInItem);
                        audioManager.setGroupGain(item.mixItemId, group.id, 1, remaining, startGain);
                    } else if (nextPhase === 'playing') {
                        if (prevPhase === 'before' && win.fadeInSec === 0) {
                            audioManager.setGroupGain(item.mixItemId, group.id, 1, 0.02, 0);
                        } else {
                            audioManager.setGroupGain(item.mixItemId, group.id, 1, 0.05);
                        }
                    } else if (nextPhase === 'fadingOut') {
                        const elapsed = Math.max(0, timeInItem - win.endSec);
                        const startGain = win.fadeOutSec > 0 ? Math.max(0, 1 - elapsed / win.fadeOutSec) : 0;
                        const remaining = Math.max(0.02, win.fadeOutEndSec - timeInItem);
                        audioManager.setGroupGain(item.mixItemId, group.id, 0, remaining, startGain);
                    } else if (nextPhase === 'after') {
                        if (prevPhase === 'playing' || prevPhase === 'fadingIn') {
                            audioManager.setGroupGain(item.mixItemId, group.id, 0, 0.05);
                        } else {
                            audioManager.setGroupGain(item.mixItemId, group.id, 0, 0);
                        }
                    }

                    if (wasAudible !== nowAudible || forceResync) {
                        needsSync = true;
                    }
                }
            }

            if (trackGroupPlayMode !== 'all') {
                const currentEligible = chosenTrackGroupId && isGroupEligiblePhase(groupPhases.get(chosenTrackGroupId));
                if (!currentEligible) {
                    const eligible = getEligibleTrackGroups();
                    const nextId = eligible.length > 0
                        ? (trackGroupPlayMode === 'sequence'
                            ? eligible[0].id
                            : eligible[Math.floor(Math.random() * eligible.length)].id)
                        : null;
                    if (nextId !== chosenTrackGroupId) {
                        chosenTrackGroupId = nextId;
                        needsSync = true;
                    }
                }
            }

            if (needsSync) {
                syncTrackSounds();
                setupTrackGroupListeners();
            }
        };

        runner.sync = syncTrackSounds;
        runner.setupListeners = setupTrackGroupListeners;
        runner.updateGroupTiming = updateGroupTiming;
        this.trackRunners.set(item.mixItemId, runner);

        setupTrackGroupListeners();
    }

    private stopTrackSync(item: MixScheduleItem) {
        const runner = this.trackRunners.get(item.mixItemId);
        if (runner) {
            if (runner.soloTimer) {
                clearTimeout(runner.soloTimer);
                runner.soloTimer = null;
            }
            this.trackRunners.delete(item.mixItemId);
        }
        const track = this.tracks.get(item.trackId);
        if (!track) return;
        // Skipping muted sounds avoids creating engines just to stop them; any engine
        // left over (e.g. a sound muted mid-playback) is disposed by cleanupUnusedEngines.
        this.getAudibleSounds(track).forEach(sound => {
            audioManager.stopSound(sound.id, item.mixItemId);
        });
        audioManager.stopTrack(item.mixItemId);
    }

    private cleanupUnusedEngines(immediate = false) {
        const activeSoundIds: string[] = [];
        const activeMixItemIds: string[] = [];
        for (const item of this.schedule) {
            if (item.fadeState !== 'idle' && item.fadeState !== 'done') {
                activeMixItemIds.push(item.mixItemId);
                const track = this.tracks.get(item.trackId);
                if (track) {
                    this.getAudibleSounds(track).forEach(sound => {
                        activeSoundIds.push(`${item.mixItemId}-${sound.id}`);
                    });
                }
            }
        }
        audioManager.cleanupEngines(activeSoundIds, immediate ? 0 : 1000);
        audioManager.cleanupTrackGains(activeMixItemIds);
    }
}

export const mixPlayer = MixPlayer.getInstance();
