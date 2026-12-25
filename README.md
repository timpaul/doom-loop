# Doom Loop

A browser-based generative music environment for creating, sequencing, and mixing ambient, drone, and experimental electronic music. Built with [Tone.js](https://tonejs.github.io/), React, and TypeScript.

**Live at [doomloop.cc](https://doomloop.cc)**

## Getting Started

```bash
npm install
npm run dev          # Start dev server
npm run build        # Production build
npm run deploy       # Deploy to GitHub Pages
```

## Architecture

```
src/
├── App.tsx              # All UI components (SoundPanel, MixDetailScreen, App)
├── App.css              # App-specific styles
├── index.css            # Base styles & CSS custom properties
├── types.ts             # Data types, defaults, and migration logic
├── AboutContent.ts      # In-app help text (rendered as markdown)
├── state/
│   └── AppContext.tsx    # React context + reducer for all app state
├── components/
│   ├── AudioVisualizer.tsx # Lazy-loaded fullscreen visualiser (2D rings + CRT static + WebGL 3D)
│   ├── MonolithScene.ts    # Zero-dependency WebGL 3D renderer for rotating brutalist monoliths
│   └── monolithBuilder.ts  # Deterministic track-structure-to-3D-sculpture generator
└── audio/
    ├── AudioEngine.ts   # Single sound source: oscillators, filters, LFOs, effects
    ├── AudioManager.ts  # Manages multiple AudioEngines, routing, and lifecycle
    ├── MixPlayer.ts     # Schedules multi-track mixes with fading and crossfading
    └── presets/          # Built-in track JSON files
```

### Audio Pipeline

Each sound gets its own `AudioEngine` instance with this signal chain:

```
Source (Noise or PolySynth)
  → Filter (bandpass/lowpass)
    → AutoFilter (LFO-modulated filter sweep)
      → Volume LFO Gain
        → Chorus → Chebyshev → Distortion → Delay → Reverb
          → Vibrato (detune LFO)
            → Panner (with optional pan LFO)
              → Output
```

`AudioManager` maps sound IDs to engine instances and syncs their parameters from the app state. `MixPlayer` sits above this, scheduling which tracks play when during a mix.

### Audio Visualiser

The fullscreen visualiser is lazy-loaded (`React.lazy`) so it adds zero weight to the initial bundle and zero runtime overhead when closed. It layers two canvases:

1. **WebGL 3D layer (`MonolithScene.ts` + `monolithBuilder.ts`):** Deterministically translates the active track's nested `soundGroups`, `sounds`, `sourceType`, octaves, active sequencer steps, and effects into a flat-shaded 3D brutalist monolith sculpture that slowly rotates around its Y axis.
2. **2D Canvas overlay (`AudioVisualizer.tsx`):** Draws the four Doom Loop rings and an audio-reactive green CRT static / horizontal interference layer driven by a native `AnalyserNode` tapped from `AudioManager.getMasterTap()`.

### State Management

All state lives in a single React reducer (`AppContext.tsx`). Changes auto-save to `localStorage`. The reducer handles tracks, mixes, sounds, and playback. Audio syncing happens in a `useEffect` that responds to state changes.

## Data Formats

Doom Loop stores tracks and mixes as JSON. You can export them from the app and re-import them — or write them by hand / generate them with AI.

### Track Format

A track is a collection of layered sounds:

```jsonc
{
  "id": "track-1234567890",       // Unique ID (typically "track-" + timestamp)
  "name": "My Track",
  "author": "",                    // Optional
  "notes": "",                     // Optional
  "sounds": [ /* array of Sound objects */ ]
}
```

### Sound Object

Each sound is either a noise generator or a tone synthesizer with sequencing, effects, and modulation:

```jsonc
{
  // --- Identity ---
  "id": "1",                       // Unique within the track
  "name": "Drone",
  "sourceType": "tone",            // "tone" or "noise"
  "noiseColor": "brown",           // Only used when sourceType is "noise"
                                   // Options: "white", "pink", "brown", "blue", "purple", "green"
  "isMuted": false,

  // --- Sequencer ---
  // 8 steps, each with its own notes and octave.
  // Only steps with a numeric ratio in stepRatios are played.
  // Steps with null ratios are skipped. A "-" ratio creates a rest.
  "stepConfigs": [
    { "activeNotes": ["C", "Eb", "G"], "octave": 3 },
    { "activeNotes": ["C", "Eb", "G"], "octave": 3 },
    // ... (8 total)
  ],
  "stepRatios": [1, 1, 2, null, null, null, null, null],
    // Integer ratios defining relative step lengths.
    // Example: [1, 1, 2] = 3 steps where the last is twice as long.
    // All nulls = continuous (no sequencing, step 1 plays forever).
    // A "-" value = a silent rest with ratio 1.
  "seqLengthScale": "minute",      // "second", "minute", or "hour" (UI scale only)
  "seqLengthRate": 30,             // Total loop length in seconds
  "playMode": "chord",             // "chord" (all notes) or "random" (one random note per step)

  // --- Envelope (ADSR) ---
  "envAttack": 0.5,                // 0–10 seconds
  "envDecay": 0.1,                 // 0–10 seconds
  "envSustain": 1.0,               // 0–1
  "envRelease": 2.0,               // 0–10 seconds
  "noteLengthRatio": 1.0,          // 0.1–1.0, percentage of step duration to play

  // --- Volume & Pan ---
  "volume": 0.5,                   // 0–1
  "pan": 0,                        // -1 (left) to 1 (right)

  // --- Filter ---
  "filterFreq": 1000,              // Static filter frequency (Hz)
  "filterQ": 1,                    // Filter resonance

  // --- Volume LFO ---
  "volLfoType": "sine",            // "sine" or "random"
  "volLfoScale": "minute",         // UI scale: "second", "minute", "hour"
  "volLfoRate": 30,                // LFO cycle duration in seconds
  "volLfoDepth": 0,                // 0–1
  "volLfoPhaseOffset": 0,          // 0–1 (0% to 100%, 1 = 360° phase offset)

  // --- Pan LFO ---
  "panLfoType": "sine",
  "panLfoScale": "minute",
  "panLfoRate": 30,
  "panLfoDepth": 0,                // 0–1
  "panLfoPhaseOffset": 0,          // 0–1 (0% to 100%, 1 = 360° phase offset)

  // --- Filter LFO (AutoFilter) ---
  "autoFilterType": "sine",        // "sine" or "random"
  "autoFilterScale": "minute",
  "autoFilterRate": 45,            // Cycle duration in seconds
  "autoFilterBaseFreq": 8000,      // Base frequency (Hz)
  "autoFilterOctaves": 1,          // Sweep range in octaves (0.1–10)
  "autoFilterPhaseOffset": 0,      // 0–1 (0% to 100%, 1 = 360° phase offset)

  // --- Detune LFO (Vibrato) ---
  "detuneLfoType": "sine",
  "detuneLfoScale": "minute",
  "detuneLfoRate": 30,
  "detuneLfoDepth": 0,             // 0–1
  "detuneLfoPhaseOffset": 0,       // 0–1 (0% to 100%, 1 = 360° phase offset)

  // --- Effects ---
  "reverbAmount": 0,               // 0–1 (wet/dry mix)
  "delayAmount": 0,                // 0–1
  "chorusAmount": 0,               // 0–1
  "distortionAmount": 0,           // 0–1
  "chebyshevAmount": 0,            // 0–1

  // --- Pitch ---
  "detune": 0                      // -50 to +50 cents
}
```

#### Notes Format

Notes use standard pitch class names: `C`, `C#`, `D`, `Eb`, `E`, `F`, `F#`, `G`, `G#`, `A`, `Bb`, `B`. Octave range is 1–5 (set per step in `stepConfigs`).

#### Sequencer Logic

The sequencer distributes time across active steps based on their ratios:

- `[1, 1, 1, 1]` → 4 equal steps
- `[1, 2]` → 2 steps, second is twice as long
- `[1, "-", 1]` → step, rest, step (rest has ratio 1)
- `[null, null, ...]` → all nulls = continuous sound (no looping)

### Mix Format

Mixes reference tracks by ID and play them sequentially (or shuffled):

```jsonc
{
  "id": "mix-1234567890",
  "name": "Sleep Mix",
  "items": [
    { "id": "item-abc", "trackId": "track-1234567890" },
    { "id": "item-def", "trackId": "track-9876543210" }
  ],
  "lengthMinutes": 60,             // Total mix duration, split evenly across tracks
  "shuffle": false,                // Randomize track order
  "repeat": false,                 // Loop when finished
  "fadeInMinutes": 2,              // Fade in at start (0–10)
  "fadeOutMinutes": 2,             // Fade out at end (0–10)
  "crossFadeMinutes": 1            // Crossfade between tracks (0–10)
}
```

#### Exported Mix Format

When exported, mixes bundle their referenced tracks for portability:

```jsonc
{
  "type": "doom-loop-mix",
  "mix": { /* MixState object */ },
  "tracks": [ /* array of TrackState objects */ ]
}
```

## Generation Guide (for Humans and AIs)

When generating tracks or mixes for Doom Loop, follow these rules to ensure the results are audible, balanced, and compatible.

### 1. Volume & Headroom
- **Default Baseline:** Use `0.25` for single sounds. Summing multiple sounds at `0.5` or higher will likely trigger the master limiter and cause distortion.
- **Chord Density:** If a sound plays 4+ note chords, use `0.15` to `0.2`.
- **Limiter:** The app has a brick-wall limiter at `-0.3dB`. It will prevent clipping but will "squash" your sound if it's too hot.

### 2. Envelopes & Drones
- **Continuous Sounds:** To create a drone, set `stepRatios` to `[null, null, ...]` and `envSustain` to `1.0`. 
- **Missing Sustain:** If `envSustain` is `0`, the sound will immediately silence after the attack/decay, regardless of the sequencer.
- **Transitions:** Use long `envAttack` and `envRelease` (5–10s) for ambient "swells".

### 3. Filters & AutoFilter
- **Filter Type:** By default, `filterFreq < 18000` Hz uses a `bandpass` filter for focused, "airy" sounds. `20000` Hz uses a `lowpass` for full-range sound.
- **AutoFilter Base:** Set `autoFilterBaseFreq` to at least `200` Hz for tone sounds to avoid muting them. For noise, you can go lower (`20-60` Hz) for "sub" pressure.
- **Sweep Range:** Keep `autoFilterOctaves` between `1` and `4` for subtle movement. `8+` octaves can create very aggressive, piercing sweeps.

### 4. Logic & Scaling
- **Sequencer Length:** `seqLengthRate` is always in **seconds**, regardless of whether the UI scale (`seqLengthScale`) is set to minutes or hours.
- **Note Names:** Only use sharp (`#`) or flat (`b`) notation: `C#` or `Db`. Do not use both in the same chord unless you want specific microtonality.
- **IDs:** Mix items (`mix.items`) MUST have a unique `id` and a `trackId` that matches one of the tracks in the `tracks` array.

### 5. AI Prompting Tip
If asking an AI to generate a mix, provide it with the `TrackState` and `SoundState` interfaces from `types.ts` and remind it that **"lower volumes and higher sustain make for better ambient drones."**

For worked examples and detailed compositional, harmonic, and sound-design reasoning behind the AI-composed community mixes (*The Entropy Archive*, *The Golden Hour Suite*, and *Kinetica*), see [AI_MIX_NOTES.md](./AI_MIX_NOTES.md).

## Creating a Mix with AI (Hosted App)

You don't need to clone this repository or write code to generate a custom mix with Claude, Gemini, or ChatGPT—you can generate a `.json` file in any AI chat and import it directly into **[doomloop.cc](https://doomloop.cc)**.

### Step 1: Give the AI a Reference (Optional, Strongly Recommended)

LLMs produce much more reliable JSON when they can see a real example. Before prompting, you can attach one of the existing community mix files from [`src/audio/community/`](./src/audio/community) (for example, [`the_golden_hour_suite.json`](./src/audio/community/the_golden_hour_suite.json) for ambient or [`kinetica.json`](./src/audio/community/kinetica.json) for rhythmic/minimalist), **or** export any mix from Doom Loop using its export button and upload that file to the AI chat.

### Step 2: Copy & Customize This Prompt

Paste the prompt below into Claude, Gemini, or ChatGPT and fill in the bracketed mood/style description:

````text
Create a complete, valid JSON mix file for the Doom Loop web synthesizer app (doomloop.cc).

Style & mood: [DESCRIBE YOUR DESIRED STYLE, MOOD, REFERENCES, AND NUMBER OF MOVEMENTS — e.g. "A 4-movement nocturnal dub-techno and warm analog drone suite, ~15 minutes total, moving from C minor to Eb major and back."]

Follow these exact schema and audio-engine rules so the file imports cleanly and sounds balanced:

1. Top-level JSON structure (valid JSON only—no comments, no trailing commas):
   {
     "type": "doom-loop-mix",
     "mix": {
       "id": "mix-<unique-slug>",
       "name": "<Mix Name>",
       "author": "<Your Name or AI>",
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
     "tracks": [ /* TrackState objects whose IDs match mix.items[].trackId */ ]
   }

2. TrackState fields:
   - id (unique string), name, author, notes
   - Track bus: transpose (0), spatialize (0–2, typically 1.2–1.6), glue (0–1), fog (0–1), drift (0–1), fripp (0–1, Frippertronics tape delay)
   - Reverb: reverbDecay (0.5–20s; use 2.5–5s for rhythmic clarity, 10–18s for ambient), reverbPreDelay (0.01–0.05), reverbLowCut (150–400), reverbHighCut (2500–11000)
   - Granulator: granulatorGrainSize (0.08–1.5), granulatorDensity (0–1), granulatorSpray (0–1), granulatorPitch (-12, 0, or 12), granulatorShimmer (0–1), granulatorReverse (0–1), granulatorFeedback (0–0.75), granulatorFreeze (false)
   - Optional soundGroups: [{ "id": "grp-1", "name": "...", "isMuted": false, "playMode": "random" | "sequence" | "all", "switchProbability": 0.6 }]
   - sounds: 4 to 7 SoundState objects per track.

3. SoundState rules:
   - sourceType: "tone" | "fm" | "metal" | "pluck" | "kick" | "noise"
   - oscillatorType (for "tone"): "sine" | "triangle" | "sawtooth" | "square" | "fatsine" | "fattriangle" | "fatsawtooth" | "fatsquare" | "pulse" | "pwm"
   - noiseColor (for "noise"): "white" | "pink" | "brown" | "blue" | "purple" | "green"
   - Sequencer: stepConfigs and stepRatios MUST each have exactly 8 entries.
     - stepConfigs[i]: { "activeNotes": ["C", "Eb", "G"], "octave": 3 }
     - Allowed note names ONLY: "C", "C#", "D", "Eb", "E", "F", "F#", "G", "G#", "A", "Bb", "B" (no Db, D#, Gb, Ab, A#).
     - Octave MUST be an integer from 1 to 5.
     - stepRatios[i]: positive integer (relative step length), "-" (a rest of ratio 1), or null (skipped). All nulls = continuous drone using step 1.
     - seqLengthRate is ALWAYS in seconds (e.g. 0.75 for fast loops, 30–60 for slow pads).
     - playMode: "chord" (play all activeNotes) or "random" (pick one note per step).
   - Mix balance & engine quirks:
     - Keep individual sound volume low (0.05–0.24; lower for pluck, metal, fm, and chords) so summing doesn't hit the -0.3 dB limiter.
     - Leave filterFreq at 20000 for normal sounds (any value < 18000 switches the filter to bandpass). Use autoFilterBaseFreq (200–6000) and autoFilterOctaves (0–3) for lowpass shaping.
     - Choose adjacent track keys that share common tones so crossfades stay harmonious.

Output ONLY the raw JSON (or provide it as a downloadable .json file).
````

### Step 3: Save the JSON File

- If the AI gives you a downloadable `.json` file, save it directly.
- If it outputs a JSON code block, copy the code, paste it into a plain-text editor (TextEdit in plain text mode, Notepad, VS Code, etc.), and save it with a `.json` extension (e.g., `my_mix.json`).

### Step 4: Upload It to Doom Loop

1. Open **[doomloop.cc](https://doomloop.cc)**.
2. **If your library is empty** (Welcome screen): click **Or import an existing track or mix** at the bottom of the welcome panel.
3. **If you already have tracks or mixes**: go to **Library → Mixes** and click **Import mix** at the bottom of the list.
4. Select your `.json` file. Doom Loop automatically imports both the mix and all of its bundled tracks into your library.
5. Open the mix and press **Play**.

### Step 5: Quick Polish

AI-generated mixes often sound 90% there on the first try. If a layer feels too loud, busy, or bright, click into that track in Doom Loop to mute a voice or nudge a few volume sliders—small adjustments usually lock the whole mix in.

If you get an `"Invalid file."` toast when importing, the AI likely included JSON comments (`// ...`), a trailing comma, or explanatory text outside the `{ ... }` braces. Paste the JSON into [jsonlint.com](https://jsonlint.com) (or ask the AI to fix its syntax errors) and re-import.

## Tech Stack

- **[Tone.js](https://tonejs.github.io/)** — Web Audio synthesis, sequencing, and effects
- **[React](https://react.dev/)** 19 — UI
- **[Vite](https://vite.dev/)** — Build tool with PWA plugin for offline support
- **[@tonaljs/tonal](https://github.com/tonaljs/tonal)** — Music theory (chord detection/parsing)

## Contributing

Fork the repo at [github.com/timpaul/doom-loop](https://github.com/timpaul/doom-loop) and submit a pull request. Track and mix contributions are welcome — see [COMMUNITY_GUIDELINES.md](COMMUNITY_GUIDELINES.md) for what we look for when reviewing submissions.

## License

- **Source code**: Licensed under the [MIT License](LICENSE).
- **Community tracks and mixes** (`src/audio/community/`): Licensed under [Creative Commons Attribution 4.0 International (CC BY 4.0)](src/audio/community/LICENSE) — free to listen, embed, remix, include in mixes, and use with attribution to the author.
- **Your own creations**: You own everything you create in Doom Loop (tracks, mixes, and recorded audio). Doom Loop claims no rights over your work.
