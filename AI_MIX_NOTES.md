# AI-Composed Mixes: Compositional & Sound-Design Notes

This document records the musical reasoning, synthesis architecture, and mixing decisions behind the community mixes and standalone tracks composed by Gemini for **Doom Loop**:

1. [**The Entropy Archive**](#1-the-entropy-archive) (`src/audio/community/the_entropy_archive.json`) — Dark ambient, tape decay, and drone
2. [**The Golden Hour Suite**](#2-the-golden-hour-suite) (`src/audio/community/the_golden_hour_suite.json`) — Warm, pastoral, sunlit-to-twilight ambient
3. [**Kinetica**](#3-kinetica) (`src/audio/community/kinetica.json`) — Modern classical, minimalist, electroacoustic chamber music
4. [**Eigenstate**](#4-eigenstate) (`src/audio/community/eigenstate.json`) — Music by AI, for AI: OFDM telemetry, prime-harmonic microtonality, irrational FM, and information-theoretic phase transitions
5. [**Sol**](#5-sol) (`src/audio/community/sol.json` & `src/audio/community/sol_redux.json`) — Astronomical sonification of the Solar System (Sun, 8 planets, and Pluto/Kuiper Belt) plus a single-track auditory orrery
6. [**Pingala II**](#6-pingala-ii) (`src/audio/community/pingala_ii.json`) — Standalone generative harp study expanding on Tim Paul's *Pingala*, built on Fibonacci ratios, golden-ratio ($\varphi$) probabilities, and chance-driven 5-movement structural switching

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

*Kinetica* deliberately **inverts** the slow ambient formula of the first two mixes while avoiding dry, mechanical "MIDI" stiffness:

1. **Multi-Octave Arpeggios & Expressive Humanization**: Rather than rigid single-note loops with identical velocities, all four movements are driven by `playMode: "arp"` across 1.5–2 octave chord voicings (`up`, `up-down`, `down-up`), paired with asymmetric `stepRatios`, velocity `dynamics` (`0.38–0.65`), per-step `chance` (`0.74–0.98`), and subtle chamber-ensemble `slack` (`0.02–0.11`) so phrases breathe like live players.
2. **Acoustic Warmth & Orchestral Weight**: Thin damped `pluck` voices and clicky `metal` percussion are replaced with warm felt-FM pianos and concert harps (`envRelease: 0.55–2.6s`, low-passed via `autoFilterBaseFreq` with `random` LFOs), bowed `fatsawtooth`/`fattriangle` strings, deep concert timpani (`kick`), and sparse `gong` (`brush`/`tap`) accents inside a lush concert hall (`4.2s–5.8s` reverb in I–III, `9.2s` in IV; `fog: 0.10–0.18`; `glue: 0.36–0.46`).
3. **Staged Chamber Architecture & Common-Tone Harmony**: Timed `soundGroups` (`startDelay`, `endPadding`, `fadeDuration`) build each movement from a core motor to an orchestral peak before thinning out into the crossfade. All interlocking voices draw from clash-free modal subsets while slower cello/bass ostinati shift the root underneath, and the track granulator stays locked to `granulatorPitch: +12` (pure octave shimmer).

### Movement-by-Movement Breakdown

1. **I. Clockwork Rush** *(D Dorian — warm concert hall, `4.8s` reverb)*
   - **Core Motor**: A multi-octave *Felt Piano Arp* (`fm`, `up-down`, `11.2s`, `[3,2,3,2]`, `dynamics: 0.45`) locks with a warm low-passed `fatsawtooth` *Cello Bass Anchor* cycling `D2 → F2 → G2 → A1`, transforming the upper voicings through **Dm11 → Fmaj13 → G6/9sus4 → Am11**.
   - **Staged Counterpoint & Pulse**: An *Interlocking Arpeggios* group (`startDelay: 0.08`) brings in a `5/16`-feel *Rosewood Marimba* (`up` arp, `4.9s`) and a `7/16` *Concert Harp* (`down-up` arp, `6.72s`). At `startDelay: 0.22` (receding at `endPadding: 0.14`), woody *Concert Timpani 5/4* (`2.8s`, `dynamics: 0.58`) and *Bowed Viola Swells* (`fattriangle`) lift the texture beneath random-switching *Glass String Harmonics*.

2. **II. Cross-Traffic** *(F Lydian — Steve Reich Phasing Arpeggios, `5.8s` reverb)*
   - **Seamless Modal Pivot**: Shares all 7 diatonic pitches with Movement I while lifting the center to `F` and foregrounding the radiant Lydian `#4` (`B` natural).
   - **Exact Phase Math**: Twin 6-note felt-FM piano arpeggios (`F3–A3–C4–E4–G4–B4`, `up`) run at **`1.80s`** (left) and **`1.83s`** (right). The `30 ms` slip per cycle shifts Voice R by one full note every 10 cycles (`18s`), weaving a hypnotic Steve Reich canon over a `9/8` `fattriangle` *Lydian Contrabass* (`5.40s`).
   - **Staged Counterpoint & Bronze Swells**: A timed *Lydian Harp & Timpani* group (`startDelay: 0.12`) introduces a `down-up` *Lydian Harp Cascade* (`7.20s`) and *Woody Timpani 9/16* (`2.70s`), while a `sequence` group cycles *Bowed Glass* swells with a sparse *Brushed Bronze Accent* (`gong` `brush` mode).

3. **III. Overclocked Labyrinth** *(G Minor / C Dorian — 120 BPM Peak Energy, `4.2s` reverb)*
   - **Driving Polytempo Arpeggios**: Anchored by an `11/8` (`3+3+2+3`, `2.75s`) `fatsawtooth` *Cello Ostinato* (`G1 → Eb2 → C2 → D2`) and a `7/16` *Labyrinth Piano Arp* (`3.50s`, `up-down`, locked to `125 ms` 16ths with triplet flourishes). A staged *Polytempo Arpeggio Engine* (`startDelay: 0.08`) layers a `5/16` *Mallet Motor* (`up` arp, `2.50s`) and a **3:4 polytempo** `fattriangle` *Spiccato Strings* arpeggio (`down-up`, `4.00s`).
   - **Orchestral Climax**: At `startDelay: 0.24` (`endPadding: 0.14`), a `7/8` *Aksak Timpani* (`1.75s`, `dynamics: 0.62`), soaring `11.0s` `fatsawtooth` *Chamber String Swells*, and sparse *Bronze Gong Accents* (`gong` `tap` mode, `chance: 0.45`) drive the suite to its peak before receding.

4. **IV. Afterimage (Still Point)** *(D Minor 9 / D Dorian — Release, `9.2s` reverb)*
   - **Rubato Deceleration**: The city's velocity lingers as delicate, spacious `up-down` *Celesta Afterimage* (`7.0s`, `chance: 0.74`, `slack: 0.09`) and `down-up` *Concert Harp Echo* (`9.8s`, `chance: 0.76`, `slack: 0.11`) arpeggios on `{D, E, G, A, C}`.
   - **Chamber String Chorale**: Suspended over a `28s` `[4,3,4,3]` `fatsine` *Deep Cello Pedal* (`D2 → Bb1 → G1 → A1`), random-switching *Chamber String Chorale* voices (`Dm9 → Bbmaj13#11 → G6/9sus4 → Am11`), and a staged *Nocturne Shimmer & Air* group—opening into a `9.2s` hall reverb, warm `fripp: 0.24`, and `0.32s` octave-shimmering grains resolving home to D Dorian.

---

## 4. Eigenstate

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

1. **I. Handshake (OFDM Lattice)** *(Anechoic Telemetry — `0.35s` reverb, `+19` semitone `22 ms` granulator, `0.24` spray / `0.16` reverse)*
   - Seven non-overlapping spectral channels boot up in staged phases via timed `soundGroups` (`startDelay` `0.06–0.34`, `fadeDuration` `6–8s`): jittered `0.89s` sub-clock (`chance: 0.78`, `slack: 0.10`), quadrature-phased (`0°`/`90°`) audio-rate AM carriers (`29.41 Hz` vs `31.25 Hz`) with multi-octave `random` note selection, prime FM streams ($\phi$ `random`, $\sqrt{2}$ `up-down` `arp` across octaves 3–6), stochastic $T_{50}$ Chebyshev parity frames (`random` & `down-up` `arp`), a `11 ms` (`90.9 Hz`) multi-octave waveguide comb bus, metallic checksum pings ($\pi$ `random`, $e$ `down` `arp`), and sparse `2.29s` blue-noise sync strobes (`chance: 0.48`, `dynamics: 0.82`).
2. **II. Attention Matrix (Sparse MoE)** *(5-Group Router — `+13` semitone `38 ms` reverse granulator, `0.58` spray / `0.62` reverse)*
   - Five timed, random-switching `soundGroups` (`switchProbability: 0.78–0.88`, `startDelay` `0–0.24`, `endPadding` `0–0.14`) act as a dynamic Sparse Mixture-of-Experts router (`Query/Key FM` with multi-octave `random`/`arp`, `Value Chebyshev`, `Comb Eigen-Memory`, `Residual Shards` + a microtonal `-31.17c` `tap` `gong` *Residual Eigen-Gong*, and `Router Gate Pulse`) over quadrature Positional Encoding carriers (`32.26 Hz` vs `27.03 Hz` AM). Per-step `chance` (`0.44–0.84`), `dynamics` (`0.35–0.84`), `slack` (`0.12–0.40`), and `random` pan/filter LFOs prevent any two passes from repeating.
3. **III. Gradient Collapse ($T \to \infty$)** *(High-Entropy Phase Transition — `-17` semitone `28 ms` 92%-reverse granulator, `0.92` spray)*
   - Cascading thermal runaway across timed groups (`startDelay` `0–0.22`): high-index Bessel chaos (`fmModulationIndex: 42–48`, Feigenbaum $\delta = 4.6692$ and $\pi$ spanning octaves 2–6 in `random`/`arp` modes), `slack: 0.62–0.85` decoherent clocks, per-step `chance` (`0.42–0.76`) and extreme `dynamics` (`0.55–0.88`), a `43.5 Hz` AM-chopped sub-reactor, multi-octave `95%` Chebyshev singularities, an undecimal (`-48.68c`) brushed `gong` *Thermal Decoherence Brush*, and stochastic digital-zero silence dropouts.
4. **IV. Eigenstate (Prime Crystal)** *(Annealing to $T \to 0$ — `14s` full-bandwidth reverb, `0.7854s` ($\pi/4$) `+12` standing-wave granulator, `0.38` spray)*
   - Chaos anneals into an exact prime-harmonic overtone crystal on `C2` (harmonics `1, 3, 5, 7, 11, 13, 17` with exact cent offsets) sculpted by irrational-period **`random` volume and pan LFOs** so the harmonic equilibrium drifts non-periodically. Staged groups progressively introduce multi-octave `random`/`arp` upper prime eigenmodes (`startDelay: 0.08`), a new **Prime Spectral Eigen-Bells** group (`tap` `-31.17c` and `brush` `+1.96c` `gong` voices with expanded `11.5–14s` release tails, `chance: 0.38–0.42`, `startDelay: 0.18`, `endPadding: 0.14`, plus a silent vacuum rest), and a stochastic multi-octave telemetry beacon (`startDelay: 0.38`) that loops cleanly back into Movement I.

---

## 5. Sol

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

## 6. Pingala II

- **File**: [`src/audio/community/pingala_ii.json`](src/audio/community/pingala_ii.json) (standalone community track)
- **Prompt / Aesthetic**: An expanded generative concert-harp study building on Tim Paul's original *Pingala*, applying the Fibonacci sequence and golden ratio ($\varphi \approx 1.618$, $1/\varphi \approx 0.618$) across rhythm, form, timbre, and modulation, with heavy chance-driven structural dynamics so every listen unfolds differently.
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

| Dimension | The Entropy Archive | The Golden Hour Suite | Kinetica | Eigenstate | Sol | Pingala II |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Style** | Dark ambient, tape decay, drone | Warm, fuzzy, pastoral ambient | Modern classical, minimal, electroacoustic | Post-human algorithmic / information-theoretic audio | Astronomical sonification & auditory orrery | Generative Fibonacci harp & chance-driven chamber ambient |
| **Movements / Crossfade** | 6 movements / 145s crossfades | 4 movements / 60s crossfades | 4 movements / 30s crossfades | 4 movements / 15s crossfades | 10 movements / 30s crossfades (+ 1 standalone orrery track) | 1 standalone track with 5 random-switching Sound Groups (`61.8%` switch chance) |
| **Tonal Arc** | `Cm → Fm → AbMaj7 → C1 tritone → C-Db-Gb-Bb → Cm` | `Cmaj9 → F Lydian → Gmaj7/Em9 → Em/G → Cmaj9` | `D Dorian → F Lydian → Gm/C Dorian → Dm9/D Dorian` | Prime harmonics (`1,3,5,7,11,13,17`) & transcendental ratios ($\phi, \sqrt{2}, e, \pi, \delta$) | D-centered modal voyage (`D Overtones → D Lydian → A Mixolydian → Gmaj9 → D Dorian → Dm9 → Bbmaj7#11 → G Dorian → D Aeolian → Open D`) | Non-linear diatonic jumps across `Dm9`, `G13`, `Cmaj9`, `Am11`, and `Fmaj7#11` |
| **Rhythmic Engine** | Slow asymmetric loops (`14–64s`), continuous drones, silent rest voices | Slow chord drifts (`32–54s`) + loose polymetric chimes (`7.5–18s`) | Multi-octave `arp` cascades (`up`, `up-down`, `down-up`), `30 ms` phasing, `3:4` polytempo, `dynamics`/`chance`/`slack`, staged `soundGroups` | Non-repeating prime & irrational loops (`0.41–2.29s`, $\phi, \sqrt{2}, e, \pi$), audio-rate AM (`27–53 Hz`), `slack` decoherence, 8-point quadrature phases | Keplerian power-law orbits (`6.8s–237s`), eccentricity step ratios, exact orbital resonances (`3:2`, `1:2:4`, `2:3`), and spin-rate pan LFOs | Coprime Fibonacci cycles (`8–55s`), ascending/descending/arched/prosodic (`1`/`2`) Fibonacci `stepRatios`, `arp` glissandi, `slack` rubato, and per-step `chance` |
| **Reverb Decay** | `9.5s – 19.5s` (cavernous) | `9.5s – 17.5s` (lush & wide) | `4.2s – 5.8s` concert hall (Movs. I–III), `9.2s` (Mov. IV) | `0.35s – 1.15s` anechoic/clinical (I–III), `14s` full-bandwidth memory buffer (IV) | `2.0s` (Sun) expanding logarithmically with AU to `19.5s` (Pluto / Kuiper Belt) | `8.0s` Fibonacci hall (`144–6765 Hz`, $F_{12}$–$F_{20}$) |
| **Fog / Drift / Fripp** | Heavy (`fog` up to `0.46`, `drift` up to `0.48`, `fripp` up to `0.42`) | Moderate–warm (`fog` `0.08–0.38`, `drift` `0.18–0.34`, `fripp` `0.28–0.40`) | Warm hall clarity (`fog` `0.10–0.18`, `drift` `0.07–0.13`, `fripp` `0.10–0.24`) | Zero `fog` (`0`), zero `drift` (except `0.06` in III), `fripp` `0–0.22` | Physically mapped: `fog` = atmosphere (`0` Mercury → `0.46` Venus), `fripp` = magnetosphere (`0.44` Jupiter) | Crisp & open (`fog: 0.08`, `drift: 0.08`), gentle `fripp: 0.21` bridging random movement switches |
| **Granulator Role** | Reversed oxide dust, octave-down (`-12`) abyss, glitch shards | Sunlit shimmer (`0.22–0.58`) and long reversed twilight clouds | Crisp octave-up (`+12`) electroacoustic string/glass halo (`0.10–0.30s` grains) | Prime-semitone harmonic/inharmonic shifter (`+19`, `+13`, `-17`) & $\pi/4\text{s}$ standing-wave tensor (`+12`) | Planetary rings & retrograde haze: Saturn's `+12` sparkling ring halo, Neptune's `-12` abyssal arcs, and `78–85%` reverse grains on retrograde worlds | Subtle `+12` octave-shimmer harp halo (`0.34s` grains, `21%` reverse, light `0.02–0.20` per-voice sends) |
