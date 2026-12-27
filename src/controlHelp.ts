/**
 * Tooltip descriptions for the control labels in the sound panels.
 *
 * Keys are `PANEL.Label`, where PANEL matches the panel name passed to
 * togglePanel() in App.tsx and Label is the visible label text.
 * Edit the sentences freely - the UI picks them up automatically.
 */

const LFO_HELP = (what: string) => ({
  Type: `Shape of the ${what} modulation: smooth sine wave or random steps.`,
  Cycle: `How long one full ${what} cycle takes, from a fraction of a second up to an hour.`,
  Phase: `Where in its cycle the ${what} LFO starts, so different tracks can be offset from each other.`,
});

export const CONTROL_HELP: Record<string, string> = {
  // FM synth
  'FM_SYNTH.Ratio / Harm': 'Frequency of the modulating oscillator relative to the note; whole numbers sound harmonic, others sound bell-like or metallic.',
  'FM_SYNTH.Index': 'How strongly the modulator bends the tone; higher values give a brighter, harsher sound.',

  // Metal synth
  'METAL.Harmonicity': 'Spacing between the partial tones; changes how clangy or bell-like the sound is.',
  'METAL.Resonance': 'Brightness of the metallic overtones.',

  // Pluck
  'PLUCK.Attack': 'Length of the noise burst that excites the string at the start of each note.',
  'PLUCK.Resonance': 'How long the string keeps ringing after being plucked.',
  'PLUCK.Dampen': 'Cutoff of the filter that darkens the string as it decays; lower is more muted.',

  // Kick
  'KICK.Pitch Decay': 'How quickly the kick drops from its starting pitch to its base note.',
  'KICK.Octaves': 'How far above the base note the kick starts before dropping.',

  // Gong
  'GONG.Mode': 'Tap strikes the gong or bowl with a soft mallet; Brush circles the rim with a gentle friction scrape that swells into resonance.',
  'GONG.Brightness': 'Balance of upper singing overtones and initial strike brightness.',

  // Sequencer
  'SEQUENCER.Ratios': 'Relative duration of each step in the sequence. A 2 plays twice as long as a 1.',
  'SEQUENCER.Length': 'Total time taken to play through all the steps once. From 100hz to 1hr.',
  'SEQUENCER.Jitter': 'Adds random variation to the timing of each step for a looser feel.',
  'SEQUENCER.Chance': 'Probability that each note plays when its step triggers.',
  'SEQUENCER.Dynamics': 'Randomizes the attack volume of each triggered note for a more organic, less mechanical feel.',
  'SEQUENCER.Play': 'Play every note in a step at once, pick one at random, or arpeggiate through them sequentially.',
  'SEQUENCER.Pattern': 'Order in which the arpeggiator steps through the notes: up-down, down-up, up, or down.',
  'SEQUENCER.Timing': 'How arpeggio notes are spaced across each step: evenly, accelerating, or decelerating using Fibonacci ratios.',

  // Tones
  'TONES.Step': 'Choose which step of the sequence you are editing.',
  'TONES.Octave': 'Shift the keyboard to view and add notes in octaves 1 to 6 without moving existing notes.',
  'TONES.Transpose': 'Shift all notes in the selected step down or up by one octave.',
  'TONES.Chord': 'Notes played by the selected step, e.g. "C E G" or "Am7".',

  // Envelope
  'ENVELOPE.Attack': 'Time for each note to fade in from silence.',
  'ENVELOPE.Decay': 'Time for the note to fall from its peak to the sustain level.',
  'ENVELOPE.Sustain': 'Level the note holds at while it is playing.',
  'ENVELOPE.Release': 'Time for the note to fade out after it ends.',
  'ENVELOPE.Length': 'What proportion of its step each note lasts for before being released.',

  // Volume
  'VOLUME.Level': 'Output level of the sound.',

  // LFOs
  'VOLUME_LFO.Type': LFO_HELP('volume').Type,
  'VOLUME_LFO.Cycle': LFO_HELP('volume').Cycle,
  'VOLUME_LFO.Depth': 'How much the volume rises and falls.',
  'VOLUME_LFO.Phase': LFO_HELP('volume').Phase,

  'PAN_LFO.Type': LFO_HELP('pan').Type,
  'PAN_LFO.Cycle': LFO_HELP('pan').Cycle,
  'PAN_LFO.Depth': 'How far the sound swings between the left and right speakers.',
  'PAN_LFO.Phase': LFO_HELP('pan').Phase,

  'FILTER.High cut': 'Rolls off frequencies above this point to make the sound warmer and darker.',
  'FILTER.Low cut': 'Rolls off low frequencies below this point to reduce muddiness and low-mid boom.',
  'FILTER_LFO.Type': LFO_HELP('filter').Type,
  'FILTER_LFO.Cycle': LFO_HELP('filter').Cycle,
  'FILTER_LFO.Depth': 'How far the filter sweeps up and down, making the sound brighter and darker.',
  'FILTER_LFO.Phase': LFO_HELP('filter').Phase,

  'DETUNE_LFO.Type': LFO_HELP('detune').Type,
  'DETUNE_LFO.Cycle': LFO_HELP('detune').Cycle,
  'DETUNE_LFO.Depth': 'How far the pitch drifts sharp and flat.',
  'DETUNE_LFO.Phase': LFO_HELP('detune').Phase,

  // Mixes (per-sound)
  'MIXES.Crossfades': 'When set to Skip, this sound waits until its track is playing solo before starting, and stops triggering new notes once the next track begins fading in.',

  // Track settings
  'TRACK.Gain': 'Adjusts the overall output level of the track in decibels (dB) without changing its effects or internal balance.',
  'TRACK.Transpose': 'Shifts the pitch of all sounds in the track up or down by semitones.',
  'TRACK.Spatialize': 'Adjusts the spatial width from mono (0%) to normal (100%) or ultra-wide (200%).',
  'TRACK.Glue': 'Binds sounds together with gentle bus compression, smoothing peaks and lifting quiet ambient details.',
  'TRACK.Fog': 'Rolls off high frequencies to soften the track and sink it into a warm, distant mist.',
  'TRACK.Drift': 'Introduces gentle, tape-style pitch drift (wow & flutter) for vintage analog warmth.',
  'TRACK.Fripp': 'Sound-on-sound tape loop that continuously layers and decays audio over long intervals (Frippertronics).',
  'TRACK.Granulator grain size': 'Length of each grain. Short grains sound glittery and textural; long grains sound like smeared, overlapping echoes.',
  'TRACK.Granulator density': 'How many grains overlap at once, from sparse and dotted to a dense, continuous cloud.',
  'TRACK.Granulator spray': 'How far back in the 16-second buffer grains are picked from, and how widely they are spread across the stereo field.',
  'TRACK.Granulator pitch': 'Transposes every grain up or down by semitones.',
  'TRACK.Granulator shimmer': 'Chance that each grain jumps up an octave (+12 st), sprinkling crystalline upper harmonics over the bed.',
  'TRACK.Granulator reverse': 'Chance that each grain plays backward, softening sharp attacks into weightless, breathing swells.',
  'TRACK.Granulator feedback': 'Feeds the grains back into the buffer so they are granulated again, building a slowly evolving wash.',
  'TRACK.Granulator freeze': 'Stops recording into the buffer so the grains keep drifting over the captured moment indefinitely.',
  'TRACK.Reverb decay': 'How long the reverb tail takes to fade away.',
  'TRACK.Reverb pre-delay': 'Delay before the reverb begins, separating the dry attack from the reverb space.',
  'TRACK.Reverb low cut': 'Removes low frequencies from the reverb tail to eliminate muddiness.',
  'TRACK.Reverb high cut': 'Rolls off high frequencies in the reverb tail for a darker, warmer sound.',
  'TRACK.Author': 'Who made this track.',
  'TRACK.AI': 'Whether AI was used to help create this track.',
  'TRACK.Notes': 'Any notes about the track, such as how it was made or when to listen to it.',
  'TRACK.GroupPlay': 'Control how groups in the track play: play all groups together, one random group at a time, or groups in sequence.',
  'TRACK.GroupSwitch': 'Probability of switching to a new group at the end of the longest sound sequencer length in the group.',

  // Sound Group
  'GROUP.Group': 'Group sounds together to control how they play. The default behavior is to play one random sound at a time, but other settings are available.',
  'GROUP.GROUP': 'Group sounds together to control how they play. The default behavior is to play one random sound at a time, but other settings are available.',
  'Group': 'Group sounds together to control how they play. The default behavior is to play one random sound at a time, but other settings are available.',
  'GROUP': 'Group sounds together to control how they play. The default behavior is to play one random sound at a time, but other settings are available.',
  'GROUP.Play': 'Play all sounds together, play one random sound at a time, or play sounds in sequence.',
  'GROUP.Switch': 'Probability of switching to a new sound when the current sound reaches the end of its sequence.',
  'GROUP.Start': 'Mixes only: delay after the track starts before this group begins playing, as a percentage of the track length.',
  'GROUP.End': 'Mixes only: amount of track time remaining after this group stops playing, as a percentage of the track length.',
  'GROUP.Fade': 'Mixes only: time taken to fade the group in after Start and out after End. Only applies when Start or End is above 0%.',

  // Effects
  'EFFECTS.Reverb': 'Amount of sound sent to the track reverb.',
  'EFFECTS.Granulator': 'Amount of sound sent to the track granulator. At 100% only the granulated grains of this sound are heard.',
  'EFFECTS.Distortion': 'Adds crunch and grit by clipping the signal.',
  'EFFECTS.Chorus': 'Thickens the sound by layering slightly detuned, delayed copies.',
  'EFFECTS.Chebyshev': 'Adds harmonics to the sound for a richer, more buzzy tone.',

  // Delay
  'DELAY.Amount': 'How loud the echoes are compared with the original sound.',
  'DELAY.Time': 'Gap between each echo.',
  'DELAY.Feedback': 'How many times the echoes repeat before fading away.',

  // Pitch
  'PITCH.Detune': 'Shifts the pitch up or down by a fixed amount.',

  // Mix settings
  'MIX.Length': 'Total running time of the mix.',
  'MIX.Variance': 'Choose whether track lengths vary randomly or are set manually using proportional ratios.',
  'MIX.VarianceAmount': 'Randomly varies how long each track plays for.',
  'MIX.Repeat': 'Start the mix again from the beginning when it finishes.',
  'MIX.Shuffle': 'Play the tracks in a random order.',
  'MIX.Stop after': 'Number of tracks to play before stopping the mix.',
  'MIX.Fade in': 'Time for the mix to fade in at the start. Up to 10 minutes',
  'MIX.Fade out': 'Time for the mix to fade out at the end. Up to 10 minutes',
  'MIX.Author': 'Who made this mix.',
  'MIX.AI': 'Whether AI was used to help create the tracks in this mix, calculated automatically from its tracks.',
  'MIX.Notes': 'Any notes about the mix, such as how it was made or when to listen to it.',
  'MIX.X fade': 'Overlap time where one track fades out as the next fades in. Up to 10 minutes',
};

