# AI-Composed Mixes: Compositional & Sound-Design Notes

This document records the musical reasoning, synthesis architecture, and mixing decisions behind the community mixes and standalone tracks composed by Gemini for **Doom Loop**:

1. [**The Entropy Archive**](#1-the-entropy-archive) (`src/audio/community/the_entropy_archive.json`) — Dark ambient, tape decay, and drone
2. [**The Golden Hour Suite**](#2-the-golden-hour-suite) (`src/audio/community/the_golden_hour_suite.json`) — Warm, pastoral, sunlit-to-twilight ambient
3. [**Kinetica**](#3-kinetica) (`src/audio/community/kinetica.json`) — Modern classical, minimalist, electroacoustic chamber music
4. [**Shatterframe**](#4-shatterframe) (`src/audio/community/shatterframe.json`) — Frenetic, glitchy, procedural breakbeat & drill'n'bass
5. [**Eigenstate**](#5-eigenstate) (`src/audio/community/eigenstate.json`) — Music by AI, for AI: OFDM telemetry, prime-harmonic microtonality, irrational FM, and information-theoretic phase transitions
6. [**Sol**](#6-sol) (`src/audio/community/sol.json` & `src/audio/community/sol_redux.json`) — Astronomical sonification of the Solar System (Sun, 8 planets, and Pluto/Kuiper Belt) plus a single-track auditory orrery
7. [**Pingala II**](#7-pingala-ii) (`src/audio/community/pingala_ii.json`) — Standalone generative harp study expanding on Tim Paul's *Pingala*, built on Fibonacci ratios, golden-ratio ($\varphi$) probabilities, and chance-driven 5-movement structural switching

Across all five mixes, the same Doom Loop audio engine is pushed into five sharply different aesthetic territories. In the first four cases, a few human post-generation tweaks were made (primarily muting a handful of voices and trimming volumes or total mix duration); the underlying harmonic plans, sequencer structures, synthesis patches, and track-bus architectures are documented below.

---

## Shared Compositional Principles

Before diving into each suite, four recurring techniques tie all three works together:

- **Common-Tone Crossfade Architecture**: Because `MixPlayer` overlaps adjacent tracks during crossfades, key centers are chosen so neighboring movements share 5–7 diatonic pitches. Transitions sound like continuous modal pivots rather than jarring key changes, and the final movement of each suite resolves back toward the opening tonal gravity.
- **Spectral Stratification**: Every voice occupies a dedicated frequency band (`lowCutFreq`, `autoFilterBaseFreq`, and octave register) and stereo position (`pan` / `panLfo`) so 5–8 simultaneous engines remain transparent without triggering the `-0.3 dB` master limiter.
- **Sound Groups for Long-Form Form**: `soundGroups` (with `random` or `sequence` switching) turn static loops into evolving arrangements—either cycling through progressively altered variations, trading timbres in a call-and-response, or inserting dedicated rest-only voices (`stepRatios: ["-"]`) so high-register textures naturally breathe and disappear.
- **Track Bus as the Acoustic Space**: Rather than treating `reverbDecay`, `reverbLowCut`/`reverbHighCut`, `fripp`, `fog`, `drift`, and the track-level `granulator` as afterthoughts, each movement's track bus is sculpted to define its physical environment—from a 19.5-second abyssal cavern to a tight 2.8-second concert hall.

---

## 1. The Entropy Archive

- **File**: [`src/audio/community/the_entropy_archive.json`](src/audio/community/the_entropy_archive.json)
- **Prompt / Aesthetic**: Inspired by William Basinski, Éliane Radigue, Aphex Twin (*Selected Ambient Works Vol. II*), and Iron Cthulhu Apocalypse.
- **Structure**: 6 continuous movements (~27.5 minutes), with slow 2-minute fade-in, 145-second crossfades, and a 5-minute fade-out.
- **Harmonic Arc**: `C Minor → F Minor (F2/C3 fifths) → Ab Major 7 / F Minor 9 → C1 Tritone Abyss → C–Db–Gb–Bb Telemetry → C Minor Thermal Equilibrium`.

### Core Reasoning

*The Entropy Archive* models **thermodynamic and magnetic decay** as a single unbroken descent. Rather than writing six unrelated dark-ambient pieces, every movement shares a gravitational pull toward **C minor / F minor / Ab major** (`C, D, Eb, F, G, Ab, Bb`), allowing 2.5-minute crossfades to feel like one slow physical transformation. A recurring structural device throughout the archive is placing a silent rest-only voice (`Tape Silence`, `Stillness`, `Quiet Breath`, `Pressure Lull`, `Signal Dropout`, `Heat Death`) inside probabilistic `soundGroups`—ensuring that melodic or textural events surface unpredictably out of emptiness rather than droning continuously.

### Movement-by-Movement Breakdown

1. **I. Ghost in the Magnetic Tape** *(C Minor — William Basinski)*
   - **Sequential Degradation**: A `sequence`-mode sound group (`Tape Loop Decay`) steps through three progressively damaged versions of the same melancholic C-minor chord loop (`Cm9 → Abmaj7 → Fm7 → Gsus4`):
     1. *Degraded Piano (Intact)* (`fattriangle`, `32s`, ratios `[3,3,2,2]`, moderate granulator `0.24`).
     2. *Degraded Piano (Frayed)* (`triangle`, `34s`, dropouts inserted via `"-"` rests, heavier granulator `0.46`).
     3. *Oxide Dropout* (`sine`, `28s`, `playMode: "random"`, sparse rests `[2,-,-,3,-,1,-,-]`, `0.70` granulator).
   - **Tape Aging Bus**: High `drift` (`0.48`), warm `fog` (`0.32`), `fripp` (`0.34`), `11.5s` dark reverb (`reverbHighCut: 3600 Hz`), and `68%` reversed granular oxide dust over a continuous `C2` `fatsine` floor and brown-noise tape hiss.

2. **II. Occam’s Resin** *(F2 / C3 — Éliane Radigue)*
   - **Acoustic Beating**: Instead of sequencer rhythms, motion emerges from slow phase interference between two continuous `F2` sawtooth oscillators (*ARP Core* panned `-0.15` and *Beating Twin* panned `+0.15`) beneath a steady `C3` `fatsine` fifth overtone.
   - **Emerging Partials**: A `random` sound group (*Harmonic Partials*) occasionally brings in upper 9th/5th FM partials (`G+C+F4`) or a minor-third shadow (`G#+Eb4`) alongside a *Stillness* rest voice, lifted by an octave-up (`granulatorPitch: +12`) granular halo with long `1.15s` grains and wide stereo (`spatialize: 1.6`).

3. **III. Rhubarb and Obsidian** *(Ab Major 7 / F Minor 9 — Aphex Twin)*
   - **Bittersweet Drift**: Two lush, slightly asymmetric pad progressions (*Distant Pad A* at `48s` and *Distant Pad B* at `54s`) alternate randomly over a continuous `G#2` (`Ab2`) sine pedal, smeared through heavy Frippertronics (`0.38`) and a cavernous `16.5s` reverb.
   - **Granular Mist**: A second group (*Obsidian Glass*) alternates between fragile high-register FM *Glass Droplets* (octave 5), a `95%`-wet *Granular Mist* voice (`granulatorAmount: 0.95`, `reverse: 0.72`, `shimmer: 0.32`), and *Quiet Breath* silence.

4. **IV. The Abyssal Engine** *(C1 / F#2 Tritone — Iron Cthulhu Apocalypse)*
   - **Subterranean Dread**: The harmonic warmth of Ab major collapses into a submerged `C1` pressure floor (`brown` noise) and a continuous `C+F#2` **tritone FM reactor**—the most unstable interval in Western harmony, slowed to a menacing crawl.
   - **Octave-Down Granulator**: Unlike every other movement, the track granulator is pitched **down an octave** (`granulatorPitch: -12`, `grainSize: 1.35s`, `reverbDecay: 18s`, `reverbHighCut: 2400 Hz`, `fog: 0.46`). Sparse metallic *Abyssal Bulkhead* groans (`C, C#, F#, Bb`) and *Deep Piston* `kick` thuds trigger inside a random `Hull Events` group and plunge into sub-bass darkness.

5. **V. Corroded Signal Logic** *(C–Db–Gb–Bb Pitch Set — Failing Telemetry)*
   - **Fractured Pointillism**: Contrast is created by tightening the reverb (`9.5s`, bright `7500 Hz` high-cut), shrinking grain size to crisp shards (`0.14s`, high `spray: 0.85`), and using a stark, symmetrical **tritone + semitone pitch set** (`C, C#, F#, Bb`).
   - **Intermittent Transmitters**: A `Signal Transmitters` group alternates between high-octave `metal` pings (*Random Wire*), short `fm` bursts (*Corroded Telemetry*), and `pluck` transients (*Dead Wire Pluck*) with prime-like delay times (`0.37s`, `0.29s`, `0.43s`) so echoes never lock into a predictable grid, punctuated by `blue`-noise *Carrier Bursts*.

6. **VI. Thermal Death Phase** *(C Minor — Equilibrium)*
   - **Dissolution into Noise**: The reverb stretches to its maximum (`19.5s`), `spatialize` widens to `1.85`, `fripp` rises to `0.42`, and `granulatorReverse` hits `0.85` with `1.5s` grains. Layered `pink` and `brown` noise strata breathe continuously while *Harmonic Vapor* (`C+G+Eb4`) and *High Frost* (`G+C+D5`) surface briefly through `85%–90%` reverb and granulator sends before vanishing into *Heat Death* silence.

---

## 2. The Golden Hour Suite

- **File**: [`src/audio/community/the_golden_hour_suite.json`](src/audio/community/the_golden_hour_suite.json)
- **Prompt / Aesthetic**: A warm, fuzzy, luminous ambient suite.
- **Structure**: 4 continuous movements (~17.3 minutes), 20-second fade-in, 60-second crossfades, 60-second fade-out.
- **Harmonic Arc**: `C Major 9 → F Major / F Lydian → G Major / E Minor 9 → E Minor / G Major → (resolves back to Cmaj9)`.

### Core Reasoning

*The Golden Hour Suite* translates the **color temperature of late-afternoon light** directly into audio parameters. As the suite progresses from golden afternoon to bright water reflections, suspended dust motes, and finally deep twilight, the **reverb high-cut filter, fog, drift, grain size, and register** trace the exact arc of the sun:

- **I. Amber Horizons**: Warm amber (`reverbHighCut: 5200 Hz`, `fog: 0.18`, `grainSize: 0.65s`)
- **II. Luminous Ripples**: Sunlit sparkle (`reverbHighCut: 7800 Hz`, `fog: 0.12`, crisp `grainSize: 0.24s`)
- **III. Crystalline Dust**: High-altitude radiance (`reverbHighCut: 11000 Hz`, `fog: 0.08`, `shimmer: 0.58`)
- **IV. Dusk Glow**: Deep, fuzzy twilight (`reverbHighCut: 3200 Hz`, `fog: 0.38`, `drift: 0.34`, `grainSize: 1.15s`, `reverse: 0.75`)

Harmonically, the suite stays strictly inside **diatonic and Lydian major-9th / minor-9th voicings** (`Cmaj9`, `Am9`, `Fmaj9`, `Gmaj7`, `Em9`), avoiding harsh dominant-7th tension so every voice floats effortlessly across 60-second crossfades.

### Movement-by-Movement Breakdown

1. **I. Amber Horizons** *(C Major 9 / C Lydian)*
   - **Dual Alternating Groups**: `Horizon Harmonies` alternates between a pastoral `triangle` pad (`Cmaj9 → Am7 → Fmaj7 → G`, `42s`, `[4,3,4,3]`) and a brighter `sine` Lydian drift (`Em7 → G → Dmaj7/F# → Em`, `48s`, `[5,3,4,4]`), while `Chime & Mallet Voices` alternates between soft `fm` mallets (`11s`) and gentle `pluck` chimes (`15s`).
   - **Warm Foundation**: A continuous `C2` sine sub-pedal and heavily reverberated (`0.72`) `pink`-noise horizon breeze ground the upper voicings without muddying the midrange (`reverbLowCut: 320 Hz`).

2. **II. Luminous Ripples** *(F Major / F Lydian)*
   - **Polymetric Water Shimmer**: To evoke sunlight glancing off moving water, faster non-integer-related loop lengths (`7.5s` FM *Water Marimba* with `0.33s` delay, `9.2s` *Sunlit Plucks*, and `13.5s` *Tidal Bells* with `0.62s` delay) cycle in `playMode: "random"` over a slow `34s` `triangle` pad (`Fmaj7 → Dm7 → Am → F`) and continuous `F2` `fatsine` current.
   - **Tighter Space**: Shortening `reverbDecay` to `9.5s` and `granulatorGrainSize` to `0.24s` (with `shimmer: 0.35`) gives the droplets definition and sparkle.

3. **III. Crystalline Dust** *(G Major / E Minor 9)*
   - **Weightless High Register**: The bass pedal is intentionally dropped out! The harmonic floor rises to octave 3 (*Halo Choir* alternating `G` and `Em` in `54s`) and octave 4 (*Sky Pad* `fatsine` cycling `Gmaj7 → Em9 → Cmaj7 → D6` in `46s`).
   - **Suspended Transients**: A `Crystalline Transients` group trades between octave-5/6 `sine` *Dust Pings* (`12s`), `fm` *Crystal Harmonics* (`16s`), and whisper-soft `metal` *Glass Motes* (`18s`), all fed heavily into a `16s` bright reverb (`11 kHz` high-cut) and high-shimmer (`0.58`) reverse granulator.

4. **IV. Dusk Glow** *(E Minor / G Major)*
   - **Settling into Warmth**: After the weightlessness of Movement III, a rich `fatsawtooth` *Low Resonator* (`E+G+B2`) and `brown`-noise *Evening Hum* (`E2`) re-anchor the low end.
   - **Fuzzy Tape Twilight**: Heavy `fog` (`0.38`), `drift` (`0.34`), `glue` (`0.48`), `fripp` (`0.40`), and a dark `17.5s` reverb (`reverbHighCut: 3200 Hz`) wrap *Final Embers*, *Twilight Swell*, and *Distant Hearth* in a warm analog haze. Ending on `Cmaj7` (`C+E+G+B`) inside both *Final Embers* and *Distant Hearth* creates a natural pivot straight back into Movement I's `Cmaj9` if the mix is repeated.

---

## 3. Kinetica

- **File**: [`src/audio/community/kinetica.json`](src/audio/community/kinetica.json)
- **Prompt / Aesthetic**: Modern classical, minimal, electroacoustic piece with fast arpeggios, interlocking loops, syncopated time signatures and tempos—harmonious and coherent while evoking the bewildering pace of modern life.
- **Structure**: 4 continuous movements (~10 minutes), 10-second fade-in, 30-second crossfades, 30-second fade-out.
- **Harmonic Arc**: `D Dorian → F Lydian → G Minor / C Dorian → D Minor 9 / D Dorian`.

### Core Reasoning

*Kinetica* deliberately **inverts** the ambient formula used in the first two mixes:

1. **Articulation Over Wash**: Instead of 12–19 second reverbs and high `fog`/`fripp`, Movements I–III use tight concert-hall reverbs (`2.8s–4.2s`, `reverbLowCut: 320–380 Hz`), minimal `fog`/`drift`/`fripp` (`0.03–0.08`), short staccato ADSR envelopes (`envAttack: 0.004–0.008s`, `noteLengthRatio: 0.42–0.52`), and `slack: 0` so `Tone.Part` locks interlocking loops sample-accurately to `Tone.Transport`.
2. **Pandiatonic & Pentatonic Counterpoint**: When `5/16`, `7/16`, `8/16`, `9/8`, `11/8`, and `3:4` polytempo loops run simultaneously, *every note in Loop A will eventually align vertically with every note in Loop B*. To guarantee that every vertical alignment sounds lush and purposeful rather than muddy, all interlocking fast voices within a movement draw from a **clash-free modal subset** (no minor seconds in the same register), while a slower cello/bass ostinato shifts the root underneath to reharmonize the invariant upper motor (a classic Philip Glass / Steve Reich technique).
3. **Octave-Locked Electroacoustic Granulation**: The track granulator is tuned strictly to `granulatorPitch: +12` (pure octave shimmer) with crisp grains (`0.10–0.18s`), ensuring the electroacoustic cloud never injects out-of-key fifths or chromatic clashes into fast modal arpeggios.

### Movement-by-Movement Breakdown

1. **I. Clockwork Rush** *(D Dorian — 140 ms base pulse, ~107 BPM 16ths)*
   - **Interlocking Polymeter**:
     - `5/16` FM *Marimba* (`0.70s`, left `-0.58`) with dotted-3-pulse delay (`0.42s`).
     - `7/16` `pluck` *Pizzicato* (`0.98s`, right `+0.58`)—5 against 7 creates a 35-pulse (`4.9s`) rotating accent cycle.
     - `8/16` syncopated `triangle` *Piano* (`1.12s`, ratios `[2,1,2,1,2]`).
     - `11/16` `metal` *Clockwork Woodblock* (`1.54s`, ratios `[2,-,2,1,2,-,3]`) and `6/16` bandpass-filtered `pink`-noise *Transit Pulse Air* (`0.84s`).
   - **Common-Tone Reharmonization**: All upper arpeggios use `{D, E, G, A, C}`. Underneath, a low-passed `fatsawtooth` *Cello Bass Anchor* cycles `D2 → F2 → G2 → A1` in asymmetric ratios `[3,2,3,2]` (`11.2s`), transforming the exact same arpeggios into **Dm11 → Fmaj13 → G6/9sus4 → Am11** with zero dissonance.

2. **II. Cross-Traffic** *(F Lydian — Steve Reich Phasing)*
   - **Seamless Modal Pivot**: Shares all 7 diatonic pitches with Movement I while lifting the center to `F` and foregrounding the radiant Lydian `#4` (`B` natural).
   - **Exact Phase Math**: Twin 6-note FM glass-piano arpeggios (`F4 → A4 → C4 → E4 → B4 → G4`) run at **`0.90s`** (left) and **`0.915s`** (right). The `15 ms` slip per cycle shifts Voice R by one full 16th note every 10 cycles (`9s`), completing a full 6-note canon rotation every `54s`.
   - **Cross-Rhythmic Counterpoint**: Cut across by a `7/16` syncopated *Lydian Pluck* (`1.05s`, `[2,1,2,1,1]`), `9/16` *Woody Timpani* (`1.35s`, `[2,-,2,-,2,-]`), `9/8` *Lydian Bass* (`2.70s`, `[2,2,2,3]`), and a `sequence` group of *Bowed Glass Swells*.

3. **III. Overclocked Labyrinth** *(G Minor / C Dorian — 125 ms base pulse, 8 notes/sec)*
   - **Peak Velocity & True Polytempo**: Accelerates to 120 BPM 16ths (`125 ms`). A `7/16` staccato `sawtooth` *String* arpeggio (`0.875s`, left) collides with a `5/16` FM *Mallet Motor* (`0.625s`, right) and a **3:4 polytempo** `pluck` line (`6` notes in `1.00s` = 6 notes/sec against 8 notes/sec).
   - **Asymmetric Foundation**: Anchored by an `11/8` (`3+3+2+3`, `2.75s`) `fatsawtooth` *Cello Ostinato* (`G1 → Eb2 → C2 → D2`, turning `{G, A, Bb, C, D, F}` into `Gm11 → Ebmaj13#11 → Cm11 → Dm11`), a `7/8` Aksak *Timpani* (`2+2+3`, `1.75s`), dotted-16th (`0.1875s`) delayed `metal` micro-clicks, and a tight `0.10s`-grain *Granular String Haze*.

4. **IV. Afterimage (Still Point)** *(D Minor 9 / D Dorian — 175 ms base pulse)*
   - **Deceleration & Emotional Release**: The pulse slows to `175 ms` (~85.7 BPM 16ths) as the city's velocity lingers in a delicate `5/16` FM *Celesta* (`0.875s`, dotted delay `0.525s`) and `7/16` *Harp Echo* (`1.225s`) on `{D, E, G, A, C}`.
   - **Chamber String Chorale**: Suspended over a 28-second `4+3+4+3` *Deep Cello Pedal* (`D2 → Bb1 → G1 → A1`) and alternating *Chamber String Chorale* voices (`Dm9 → Bbmaj13#11 → G6/9sus4 → Am11`), while the acoustic space opens out to a `7.5s` hall reverb, gentle Frippertronics (`0.18`), and `0.30s` octave-shimmering glass grains—resolving cleanly back to Movement I's D Dorian center.

---

## 4. Shatterframe

- **File**: [`src/audio/community/shatterframe.json`](src/audio/community/shatterframe.json)
- **Prompt / Aesthetic**: Frenetic, glitchy breakbeat and drill'n'bass—relentless pace, heavy procedural randomness so every listen is different yet recognisably the same piece, with moments on the brink of structural collapse that always snap back onto the grid.
- **Structure**: 4 continuous movements (~8.5 minutes), 3-second fade-in, 10-second DJ-style crossfades (`skipCrossfades: true` on meltdown/ratchet voices), 10-second fade-out, `spread: 0.08`.
- **Tempo & Harmonic Arc**: `160 BPM (1.50s bar, F Phrygian) → 166.7 BPM (1.44s bar, F Phrygian / Db Lydian) → 171.4 BPM (1.40s bar, C Locrian / F Phrygian) → 160 BPM (1.50s bar, F Minor / F Dorian)`.

### Core Reasoning

Because Doom Loop has **no sample playback**, *Shatterframe* synthesizes an entire breakbeat and jungle/drill'n'bass rig from scratch by pushing the ambient engine's primitives to their extremes:

1. **Weighted Rests & Exact 16th/32nd/64th Breakbeat Grids**: By using empty-note steps (`activeNotes: []`) with arbitrary numeric `stepRatios`, classic syncopated breakbeat patterns (Amen Break kicks on `0, 2, 10, 11/16`, Amen snares on `4, 7, 9, 12, 15/16`, 2-step chops, and 22.8 Hz 64th-note buzz-rolls) fit cleanly inside the 8-step sequencer.
2. **Synthesized Drum Kit**: `kick` (`MembraneSynth` with `0.018–0.05s` pitch decay and `distortion: 0.32–0.62`) supplies punchy sub-kicks; bandpass-filtered `white`/`pink` noise (`filterFreq: 1750–3600 Hz`, `Q: 1.5–3.0`) + distortion creates razor-sharp breakbeat snares; `purple` noise and randomized `metal` synths drive Amen rides and micro-percussion.
3. **5-Group Combinatorial Mutation**: Every movement runs **five independent `random` sound groups simultaneously** (`Kick`, `Snare`, `Hats/Shards`, `Reese/Sub/Acid Bass`, `Glitch/Stabs`) with high `switchProbability` (`0.55–0.82`). Every 1–2 bars, each layer independently mutates into a different pattern, producing hundreds of unique bar combinations while remaining locked to the same key, tempo, and motif vocabulary.
4. **Controlled Collapse Without Falling Apart**:
   - **Clock-Slip Meltdowns**: Each snare and glitch group includes a high-`slack` (`0.52–0.72`) pattern that temporarily detaches from `Tone.Transport`—stretching and compressing timing like a jamming tape deck—while slamming into `72–95%` track granulator (`35–65 ms` grains, `55–78%` reverse), `chebyshev` wave-folding, comb-feedback delays (`43–47 ms`), and `50 ms` random pan/detune LFOs, before snapping back to a `slack: 0` locked pattern on the next cycle.
   - **Floor-Drop Fakeouts**: Each kick group includes a pattern that hits beat 1, drops into a 12–14 sixteenth vacuum while glitches scream overhead, then fires rapid pickup kicks into the next downbeat.
   - **Unbreakable Dry Anchor**: An always-on, dry, low-volume metallic/FM rimshot backbeat sits outside the mutating groups on beats 2 & 4, keeping the listener's internal pulse oriented even at the peak of Movement III's chaos.

### Movement-by-Movement Breakdown

1. **I. Amen Fracture** *(160 BPM — `1.50s` bar, F Phrygian)*
   - Establishes the core Amen kick/snare/ride vocabulary alongside F Phrygian `fatsawtooth` Reese bass, `fatsine` 808 subs, `fm` neuro growls, dotted-8th (`0.28125s`) delayed Fm9 rave stabs, and `pluck` 303 acid squelches, interrupted by `32nd Drill Ratchet` rolls and `slack: 0.55` snare collapses.
2. **II. Clockwork Neurosis** *(166.7 BPM — `1.44s` bar, `90 ms` 16th, F Phrygian / Db Lydian)*
   - Accelerates into Squarepusher/Photek polymetric territory: `7/16` metallic rides (`0.63s`), `3/4` resonant `sawtooth` acid lines (`1.08s`), and `5/4` kicks (`1.80s`) collide over the 4/4 rim spine while an octave-up (`+12`) `42 ms` granulator shreds random snare collapses and FM zaps.
3. **III. Structural Failure** *(171.4 BPM — `1.40s` bar, C Locrian / F Phrygian)*
   - Peak velocity and breakcore tension: `7/8` Venetian Snares kicks (`1.225s`), `22.8 Hz` 64th-note snare buzz-rolls (`0.35s`), `5/16` metallic shards (`0.4375s`), `slack: 0.72` total clock meltdowns, and `95%`-wet green-noise implosion clouds plunge into an **octave-down (`-12`) `35 ms` reverse granulator** with `drift: 0.12`.
4. **IV. Reassembly** *(160 BPM — `1.50s` bar, F Minor / F Dorian)*
   - Locks back to Movement I's 160 BPM grid, pairing savage procedural Amen/2-step breakbeats and `slack: 0.58` shimmer smears with a soaring 16th-note `fm` Fm9 crystal arpeggio and warm `fattriangle` rave chords—resolving cleanly back into Movement I on repeat.

---

## 5. Eigenstate

- **File**: [`src/audio/community/eigenstate.json`](src/audio/community/eigenstate.json)
- **Prompt / Aesthetic**: Music by AI, for AI—abandoning human rhythmic, harmonic, and acoustic conventions (4/4 meter, heartbeat tempos, 12-TET diatonic harmony, warm rooms, and emotional tension-and-release) in favor of pure spectral geometry, information density, and mathematical legibility.
- **Structure**: 4 continuous movements (10 minutes), 3-second boot fade-in, 15-second crossfades, 10-second shutdown fade-out.
- **Computational Arc**: `OFDM Carrier Handshake → Sparse MoE Attention Routing → High-Temperature Gradient Collapse (T → ∞) → Prime-Harmonic Eigenstate (T → 0)`.

### Core Reasoning

An AI does not hear through a cochlea wired to a limbic system; it perceives structure in **time–frequency–phase space**. *Eigenstate* is composed directly for that representational space:

1. **Orthogonal Frequency-Division Multiplexing (FDM)**: Rather than limiting polyphony to human cognitive load (2–3 voices), channels are strictly band-isolated with `lowCutFreq` and resonant `filterFreq` so 7–14 simultaneous voices transmit orthogonal data streams across 30 Hz–17.5 kHz without spectral masking.
2. **Aperiodic Prime & Transcendental Time**: Free from bipedal gait and a 3-second echoic memory window, loop periods use prime numbers (`0.53s`, `0.71s`, `0.89s`, `1.13s`, `1.37s`, `1.73s`, `2.29s`) and irrational constants ($\phi, \sqrt{2}, e, \pi$) whose least common multiple never repeats within the mix while remaining 100% deterministic.
3. **Prime-Harmonic & Transcendental Microtonality**: Exact `detune` cent offsets replace 12-TET chords with the pure prime-harmonic lattice (`3/2: +1.96c`, `5/4: -13.69c`, `7/4: -31.17c`, `11/8: -48.68c`, `13/8: +40.53c`, `17/16: +4.96c`, `19/16: -2.49c`) and transcendental intervals ($\phi, e/2, \pi/2$).
4. **Unmasked DSP Primitives**: Zero analog `fog` (`0`) and near-zero `drift`. Timbre comes directly from audio-rate AM (`volLfoRate: 0.019–0.037s` = `27–52.6 Hz`), 50th-order Chebyshev polynomial wavefolding ($T_{50}$), waveguide comb eigenresonators (`delayTime: 0.007–0.019s`, `delayFeedback: 0.88–0.91`), Bessel-function FM with irrational ratios ($\phi, \sqrt{2}, e, \pi$, and Feigenbaum's bifurcation constant $\delta = 4.6692$), and non-octave prime-semitone granulation (`+19`, `+13`, `-17`).

### Movement-by-Movement Breakdown

1. **I. Handshake (OFDM Lattice)** *(Anechoic Telemetry — `0.35s` reverb, `+19` semitone `22 ms` granulator)*
   - Seven non-overlapping spectral channels run simultaneously: `0.89s` sub-clock, quadrature-phased (`0°`/`90°`) audio-rate AM carriers (`29.41 Hz` vs `31.25 Hz`), prime FM streams ($\phi$, $\sqrt{2}$), sequential $T_{50}$ Chebyshev parity frames (`1.13s`/`1.37s`), a `11 ms` (`90.9 Hz`) waveguide comb bus, metallic checksum pings ($\pi$, $e$), and `2.29s` blue-noise sync strobes.
2. **II. Attention Matrix (Sparse MoE)** *(5-Group Router — `+13` semitone `38 ms` reverse granulator)*
   - Five independent `soundGroups` act as a Sparse Mixture-of-Experts router (`Query/Key FM`, `Value Chebyshev`, `Comb Eigen-Memory`, `Residual Shards`, `Router Gate Pulse`) over a continuous quadrature-phased Positional Encoding carrier pair (`32.26 Hz` vs `27.03 Hz` AM creating a `5.23 Hz` envelope beat).
3. **III. Gradient Collapse ($T \to \infty$)** *(High-Entropy Phase Transition — `-17` semitone `28 ms` 92%-reverse granulator)*
   - High-index Bessel chaos (`fmModulationIndex: 42–48`, Feigenbaum $\delta = 4.6692$ and $\pi$), `slack: 0.65–0.82` decoherent clocks, a `43.5 Hz` AM-chopped sub-reactor, `95%` Chebyshev singularities, and stochastic digital-zero silence dropouts (`0.003–0.005s` release) creating 1-bit information contrast.
4. **IV. Eigenstate (Prime Crystal)** *(Annealing to $T \to 0$ — `14s` full-bandwidth reverb, `0.7854s` ($\pi/4$) `+12` standing-wave granulator)*
   - Chaos anneals into an exact prime-harmonic overtone crystal on `C2` (harmonics `1, 3, 5, 7, 11, 13, 17`) arranged in an 8-point quadrature phase lattice (`0°–315°`) modulated by irrational-period LFOs ($\phi, \sqrt{2}, \sqrt{3}, \sqrt{5}, \sqrt{7}, \sqrt{11}, e, \pi$), paired with a prime-period telemetry beacon (`0.53s`/`0.89s`) that loops cleanly back into Movement I.

---

## 6. Sol

- **Files**: [`src/audio/community/sol.json`](src/audio/community/sol.json) (10-movement mix) and [`src/audio/community/sol_astrolabe.json`](src/audio/community/sol_astrolabe.json) (standalone single-track auditory astrolabe `"Sol"`)
- **Prompt / Aesthetic**: A consistent, physically grounded sonification of the numerical properties of the Solar System—from Sol's photosphere outward across all eight planets to Pluto and the Kuiper Belt—balanced for musical beauty and cohesive crossfades.
- **Structure**: 10 continuous movements (26 minutes), 15-second fade-in, 30-second crossfades, 45-second fade-out, `lengthVariance: "ratios"`, `repeat: true`.
- **Harmonic Arc**: `D Overtone Series (Sol) → D Lydian (Mercury) → A Mixolydian / Dmaj9 (Venus) → Gmaj9 / Em9 (Earth) → D Dorian (Mars) → Dm9 / Fmaj7 (Jupiter) → Bbmaj7#11 / Gm9 (Saturn) → G Dorian / Cm9 (Uranus) → D Aeolian / Dm11 (Neptune) → Open D / Dmaj9 (Pluto & Kuiper Belt → resolves back to Sol)`.

### Physical → Audio Mapping Schema

1. **Heliocentric Distance ($a$, AU) → `reverbDecay` & `reverbPreDelay`**: Tight solar core (`2.0s` / `4 ms`) expanding logarithmically to `19.5s` / `110 ms` at the heliopause.
2. **Planetary Radius ($R$) → Movement Duration (`mix.items[].weight`)**: Cube-root scaled ($T \propto R^{1/3}$, excluding Sol, which stays as a brief prologue) so giant planets command the longest spans without dwarfing the smaller worlds (Pluto `1:15`, Mercury `1:36`, Mars `1:47`, Venus `2:09`, Earth `2:12`, Neptune `3:26`, Uranus `3:28`, Saturn `4:35`, Jupiter `4:52`).
3. **Mass ($M$) → Fundamental Octave, `lowCutFreq`, & Track `glue`**: Deepest octaves (`1–2`) and heaviest gravitational compression (`glue: 0.76–0.78`) for Sol and Jupiter; weightless high registers (`4–6`, `glue: 0.14–0.24`) for Mercury and Pluto.
4. **Orbital Period ($T_{\text{orb}}$) → `seqLengthRate`**: Power-law compressed ($T_{\text{seq}} \propto T_{\text{orb}}^{0.45}$, anchored at Earth = `16.0s`), preserving exact resonances: Mercury's `3:2` spin–orbit (`6.8s` vs `10.2s`), Jupiter's `1:2:4` Galilean Laplace resonance (`3.2s / 6.4s / 12.8s`), and Neptune–Pluto's `2:3` resonance (`158s` vs `237s`).
5. **Eccentricity ($e$) → `stepRatios` & `slack`**: Circular orbits (Venus `0.007`, Neptune `0.009`) use symmetric `[2,2,2,2]` / `[4,4,4,4]` ratios; elliptical orbits (Mercury `0.206`, Mars `0.093`, Pluto `0.249`) accelerate at perihelion and linger at aphelion (`[1,2,4,2]`, `[1,1,2,3,5,4,2,1]`).
6. **Rotational Period & Retrograde Spin → `panLfoRate`, `volLfoRate`, `panLfoPhaseOffset`, & `granulatorReverse`**: Fast gas-giant spins swirl briskly (`4.96s` Jupiter, `5.35s` Saturn); retrograde bodies (Venus, Uranus, Pluto, Triton) invert stereo LFO phase (`0.5`) and lean heavily into reversed grains (`0.78–0.85`).
7. **Axial Tilt (Obliquity) → `spatialize`, `panLfoDepth`, `autoFilterOctaves`, & `detuneLfoDepth`**: Upright Mercury (`0.03°`) stays centered (`spatialize: 0.85`, `panLfoDepth: 0.06`), whereas sideways-rolling Uranus (`97.77°`) sweeps `spatialize: 1.90`, `panLfoDepth: 0.92`, and a `2.6`-octave seasonal filter swing.
8. **Temperature, Atmosphere, Composition, Magnetism, Rings & Moons**: Surface temperature maps to `filterFreq`/`reverbHighCut`; atmosphere and wind speed map to `fog`, `drift`, and `noise` (`filterQ: 4.5` blue-noise whistling for Neptune's 2,100 km/h winds); composition selects synth families (plasma `fatsawtooth`+`chebyshev`, rocky/metallic `pwm`/`fatsquare`/`fattriangle` bowed-brass & string swells, gas `fatsine`/`fattriangle`, icy `fm`/`sine`); magnetic fields map to `fripp`/`chorus` (`0.44` on Jupiter); rings map to the track `granulator` (Saturn's `0.14s` `+12` shimmer halo); and moons live in dedicated `soundGroups`.

### Standalone Track: *Sol Redux* 

`src/audio/community/sol_redux.json` condenses the entire Solar System into a single playable track in **D Lydian / Dmaj9** so every real-time planetary conjunction is consonant: a continuous `D1+A1` Sun drone beneath all eight planets orbiting simultaneously at half-scale Keplerian periods (`3.4s` Mercury through `79.0s` Neptune), each retaining its own timbre, octave, eccentricity ratios, and rotational pan LFO, topped by a probabilistic `Moons, Rings & Kuiper Belt` group. Halfway through the mix, the sun and inner planets fade away and we're left amongst the outer gas giants.

---

## 7. Pingala II

- **File**: [`src/audio/community/pingala_ii.json`](src/audio/community/pingala_ii.json) (standalone community track)
- **Prompt / Aesthetic**: An expanded generative concert-harp study building on Tim Paul's *Pingala* (from `procedures.json`), applying the Fibonacci sequence and golden ratio ($\varphi \approx 1.618$, $1/\varphi \approx 0.618$) across rhythm, form, timbre, and modulation, with heavy chance-driven structural dynamics so every listen unfolds differently.
- **Structure**: 1 standalone track containing **5 contrasting Sound Groups** governed by track-level random switching (`groupPlayMode: "random"`, `groupSwitchProbability: 0.618`) over **2 continuous chance-driven sympathetic harp layers** (17 sounds total; 5 engines active at any moment).
- **Harmonic Territory**: Unified white-key diatonic pitch collection (`C, D, E, F, G, A, B`) pivoting freely across five modal rooms: `I · Dm9 Harp Cascade`, `II · G13 Lydian Flourish`, `III · Cmaj9 Glass Stillness`, `IV · Am11 Nocturne`, and `V · Fmaj7#11 Golden Spiral`.

### Core Reasoning

1. **Macro-Level Chance Architecture**: Instead of cycling deterministically through a fixed chord progression, `groupPlayMode: "random"` with `groupSwitchProbability: 0.618` chooses a random starting movement and rolls a golden-ratio transition every time the active group's longest sequence finishes (`21s` or `34s`). Because all five movements share the exact same diatonic pitch set, any of the 20 possible group-to-group jumps is harmonically consonant, with an `8s` reverb (`144–6765 Hz`, $F_{12}$–$F_{20}$), Frippertronics (`fripp: 0.21`), and subtle octave-up granulation bridging every transition.
2. **Fibonacci & $\varphi$ Across Every Dimension**:
   - **Rhythm & Arpeggio Glissandi (`stepRatios`)**: Ascending expansions (`[1,1,2,3,5,8,13,21]`), descending contractions (`[21,13,8,5,3,2,1,1]`), *meru* arches (`[1,2,3,5,8,5,3,2]`), rest-woven sparse patterns (`"-"`), and Pingala's original Sanskrit *laghu/guru* (`1`/`2`) prosodic meter (`[1,2,1,1,2,1,2,2]`). Combining `playMode: "arp"` with Fibonacci step ratios naturally turns short ratios (`1, 1, 2`) into rapid harp glissandi and long ratios (`8, 13, 21`) into spacious rolled phrases.
   - **Coprime Polymetric Cycles**: Simultaneous voices run on coprime Fibonacci sequence lengths (`8s`, `13s`, `21s`, `34s`, `55s`) and `random` LFO cycles, so if a movement lingers for multiple cycles, its internal voices never repeat the same phase alignment.
   - **Timbre, Space & Probability**: Fibonacci FM harmonicities (`1`, `1.5`, `1.618`, `2`, `3`, plus a `2.756` bronze singing-bowl bell), golden-ratio delay times (`0.382s`, `0.618s`, `1.618s`), `spatialize: 1.62`, and per-voice `chance` (`0.382–0.82`), `dynamics` (`0.42–0.80`), and `slack` (`0.12–0.25`) for human rubato.
3. **Performance & Mix Tuning**: Following listening tests, per-voice `granulatorAmount` sends were balanced down to `0.02–0.20` (`granulatorDensity: 0.34`, `granulatorFeedback: 0.24`) so the shimmer remains an airy halo, and heavy DSP nodes were streamlined—replacing continuous multi-oscillator `gong` and `fat*` patches with lightweight `fm`/`triangle`/`sine` equivalents, right-sizing rapid `arp` release tails (`2.6s`) to avoid PolySynth voice pile-up, and bypassing redundant per-sound `delay`/`chorus` buffers.

### Layer & Movement Breakdown

- **Continuous Sympathetic Bed (ungrouped)**: *Soundboard Resonance* (`sine`, `55s`, `chance: 0.618`, random volume/pan/filter LFOs) and *Sympathetic Strings* (`fm`, `34s`, `chance: 0.382`) float unpredictably underneath whichever movement is active.
- **I · Dm9 Harp Cascade**: Multi-octave `fm` concert harp arpeggios (`21s`), a softened `pulse` heritage voice honoring *Pingala* (`13s`, descending Fibonacci ratios), and a sparse `triangle` `D2/A2` bass harp (`21s`).
- **II · G13 Lydian Flourish**: Ascending `triangle` sweeping harp arpeggios (`21s`), *laghu/guru* `pluck` pizzicato (`8s`, `0.382s` delay), and high-register $\varphi$-harmonic FM bells (`fmHarmonicity: 1.618`, `13s`).
- **III · Cmaj9 Glass Stillness**: Pure `sine` flageolet harmonics (`34s`), sparse `fm` singing-bowl taps (`fmHarmonicity: 2.756`, `34s`), and a `down-up` warm `fm` harp arch (`21s`).
- **IV · Am11 Nocturne**: Descending `fm` low kora/harp (`fmHarmonicity: 3`, `21s`), syncopated muted `pluck` (`13s`, `0.618s` delay), and low-passed `triangle` swells (`21s`).
- **V · Fmaj7#11 Golden Spiral**: Arched `triangle` Lydian harp (`13s`), high `fm` crystal overtones (`21s`), and a sparse `sine` `F2/C3` sub harp (`21s`).

---

## Side-by-Side Comparison

| Dimension | The Entropy Archive | The Golden Hour Suite | Kinetica | Shatterframe | Eigenstate | Sol | Pingala II |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Style** | Dark ambient, tape decay, drone | Warm, fuzzy, pastoral ambient | Modern classical, minimal, electroacoustic | Frenetic glitch-breakbeat, jungle & drill'n'bass | Post-human algorithmic / information-theoretic audio | Astronomical sonification & auditory orrery | Generative Fibonacci harp & chance-driven chamber ambient |
| **Movements / Crossfade** | 6 movements / 145s crossfades | 4 movements / 60s crossfades | 4 movements / 30s crossfades | 4 movements / 10s DJ crossfades | 4 movements / 15s crossfades | 10 movements / 30s crossfades (+ 1 standalone orrery track) | 1 standalone track with 5 random-switching Sound Groups (`61.8%` switch chance) |
| **Tonal Arc** | `Cm → Fm → AbMaj7 → C1 tritone → C-Db-Gb-Bb → Cm` | `Cmaj9 → F Lydian → Gmaj7/Em9 → Em/G → Cmaj9` | `D Dorian → F Lydian → Gm/C Dorian → Dm9/D Dorian` | `F Phrygian → F Phryg/Db Lyd → C Locrian → Fm/F Dorian` | Prime harmonics (`1,3,5,7,11,13,17`) & transcendental ratios ($\phi, \sqrt{2}, e, \pi, \delta$) | D-centered modal voyage (`D Overtones → D Lydian → A Mixolydian → Gmaj9 → D Dorian → Dm9 → Bbmaj7#11 → G Dorian → D Aeolian → Open D`) | Non-linear diatonic jumps across `Dm9`, `G13`, `Cmaj9`, `Am11`, and `Fmaj7#11` |
| **Rhythmic Engine** | Slow asymmetric loops (`14–64s`), continuous drones, silent rest voices | Slow chord drifts (`32–54s`) + loose polymetric chimes (`7.5–18s`) | Sample-locked fast polymeters (`5/16`, `7/16`, `9/8`, `11/8`), `15 ms` phasing, `3:4` polytempo | 160–171.4 BPM synthesized breaks, 5-group random mutation, `7/8` & `5/4` cross-rhythms, `slack` clock-slips, 64th buzz-rolls | Non-repeating prime & irrational loops (`0.41–2.29s`, $\phi, \sqrt{2}, e, \pi$), audio-rate AM (`27–53 Hz`), `slack` decoherence, 8-point quadrature phases | Keplerian power-law orbits (`6.8s–237s`), eccentricity step ratios, exact orbital resonances (`3:2`, `1:2:4`, `2:3`), and spin-rate pan LFOs | Coprime Fibonacci cycles (`8–55s`), ascending/descending/arched/prosodic (`1`/`2`) Fibonacci `stepRatios`, `arp` glissandi, `slack` rubato, and per-step `chance` |
| **Reverb Decay** | `9.5s – 19.5s` (cavernous) | `9.5s – 17.5s` (lush & wide) | `2.8s – 4.2s` (Movs. I–III), `7.5s` (Mov. IV) | `0.65s – 1.65s` (tight warehouse/breakbeat room) | `0.35s – 1.15s` anechoic/clinical (I–III), `14s` full-bandwidth memory buffer (IV) | `2.0s` (Sun) expanding logarithmically with AU to `19.5s` (Pluto / Kuiper Belt) | `8.0s` Fibonacci hall (`144–6765 Hz`, $F_{12}$–$F_{20}$) |
| **Fog / Drift / Fripp** | Heavy (`fog` up to `0.46`, `drift` up to `0.48`, `fripp` up to `0.42`) | Moderate–warm (`fog` `0.08–0.38`, `drift` `0.18–0.34`, `fripp` `0.28–0.40`) | Minimal for clarity (`0.03–0.08` in I–III; `0.10–0.18` in IV) | Near-zero (`0–0.06`, `drift: 0.12` in III), heavy `glue` (`0.65–0.78`) | Zero `fog` (`0`), zero `drift` (except `0.06` in III), `fripp` `0–0.22` | Physically mapped: `fog` = atmosphere (`0` Mercury → `0.46` Venus), `fripp` = magnetosphere (`0.44` Jupiter) | Crisp & open (`fog: 0.08`, `drift: 0.08`), gentle `fripp: 0.21` bridging random movement switches |
| **Granulator Role** | Reversed oxide dust, octave-down (`-12`) abyss, glitch shards | Sunlit shimmer (`0.22–0.58`) and long reversed twilight clouds | Crisp octave-up (`+12`) electroacoustic string/glass halo (`0.10–0.30s` grains) | Live `35–65 ms` beat-repeater / reverse buffer-shredder (`0`, `+12`, `-12`) | Prime-semitone harmonic/inharmonic shifter (`+19`, `+13`, `-17`) & $\pi/4\text{s}$ standing-wave tensor (`+12`) | Planetary rings & retrograde haze: Saturn's `+12` sparkling ring halo, Neptune's `-12` abyssal arcs, and `78–85%` reverse grains on retrograde worlds | Subtle `+12` octave-shimmer harp halo (`0.34s` grains, `21%` reverse, light `0.02–0.20` per-voice sends) |
