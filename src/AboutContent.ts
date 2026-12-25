export const aboutMarkdown = `
# What _is_ this?

Doom Loop is a web app for creating, sequencing, and mixing generative music and soundscapes.
It's a cross between a synth, and sequencer and a music player, and it's designed specifically for making ambient, drone and experimental electronic music. 

A few notes on how it works...

## Library and Community

The Library is where _your_ tracks and mixes live. Everything here is editable and stored locally.
The Community is where other people have shared tracks and mixes.
You can add a track or mix from the Community to your Library, and then edit it.
You can also submit your own track or mix to the Community (see the [Community Guidelines](https://github.com/timpaul/doom-loop/blob/main/COMMUNITY_GUIDELINES.md) for what we look for).

## Tracks 

Tracks are where you create your individual musical and sonic ideas. They're comprised of different sounds sources layered on top of each other, with optional effects and automation applied to them. There's also a bit of sequencing available too. 

Tracks have no fixed length - they're designed to continue indefinitely whilst you tweak their parameters, or just let them run on their own. 
If you hover over the label of a parameter, you'll see a tooltip explaining what it does.

## Sounds

Sounds have a source, an envelope, a sequencer and effects. Parameters on all sounds can be modulated using automation LFOs.

LFO cycles can be set to anything between 1 millisecond and 1 hour - perfect for very slowly evolving sounds.

If you know chord notation you can just type what you want into the tones panel, but there's also a little single-octave keyboard you can use.

If you drag a sound on top of another one it groups them. You can apply settings to a group that determine how the sounds play.

## Sequencer

The sequencer is... unconventional. Instead of directly specifying note or chord lengths, you instead define the overall loop length and the _relative_ lengths of each step, expressed as integer ratios. 

So for example, ratios of 1, 1, 1, 2 would define a 4 step sequence where the last step plays for twice as long as the other 3. 
If no ratios are provided step 1 is used to create a continuous sound with no looping.
A dash in a step ratio field makes it act like a rest with a ratio of 1.

You can set the sequencer to play all notes at once, pick one at random, or arpeggiate through them sequentially - good for generating evolving melodies and patterns based on chords.


## Mixes

You can combine multiple tracks into Mixes, which work a lot like playlists in other music apps; you can shuffle and repeat and add and remove tracks. 

Unlike standard playlists though, a Doom Loop mix has you define the overall mix length, and then distributes the tracks across the mix.

Track lengths can either be assigned randomly, or as a percentage of the overall mix length.

You can set mixes to fade in and out and crossfade between tracks. Fades can last up to 10 minutes - great for creating sleep mixes or slowly evolving ambient suites.

Note that if you delete a track from a mix it will NOT remove the track from your library. But if you delete a track from your library it will also be removed from any mixes that it's in.


## Importing and exporting tracks and mixes

Doom Loop stores all your track and mix data on your device, which means there's no need for accounts and cloud storage. But it does make it harder to work on tracks and mixes across multiple devices.

To help with this, you can export tracks and mixes as JSON files from one device, and then import them into another device. And of course, you can also then share tracks and mixes with other people! 
When you import a mix, Doom Loop will also add any tracks from it that you don't already have.

There's also a record feature (top right) that lets you record a mix or track and export it as a WAV file.


## Embed player

You can embed any track or mix — from your Library or the Community — into another website or blog using the Embed button. This opens a live preview along with an HTML iframe snippet you can copy and paste into your page.

For Community tracks and mixes, Doom Loop generates a short embed link. For your own tracks and mixes, the data is compressed directly into the embed URL itself, so it plays anywhere without needing an account or cloud hosting.

When embedding a track, you can leave it set to Infinite playback or choose a Fixed length (from 1 minute up to 8 hours). Setting a fixed length also enables mix-specific group settings (Start, End and Fade) and adds a progress bar to the player.

Embedded mixes include next/previous track controls and a progress bar, and clicking the title or the Doom Loop icon in any embedded player opens the track or mix directly in Doom Loop.


## Visualiser

Any track or mix — from your Library or the Community — can be viewed in the fullscreen Audio Visualiser by clicking the waveform button in the top right (next to the record button).

The visualiser generates a slowly rotating 3D architectural sculpture directly from the structure of the track that's currently playing: its nested sound groups, individual sound types, sequencer steps, and effects. Simpler tracks produce stark, minimal forms, while denser multi-group tracks build more complex interlocking structures. In a mix, the sculpture updates as playback moves from track to track.

Layered over the 3D sculpture are the four Doom Loop rings and a subtle layer of green CRT static and horizontal interference lines driven by the live audio.

Controls and keyboard shortcuts (the top bar and cursor hide automatically after a few seconds of inactivity, making it easy to watch or screen-record cleanly):

- **Space** — Play or pause
- **L** — Show or hide the four Doom Loop rings
- **B** — Show or hide the 3D monolith sculpture
- **H** — Show or hide the title and \`doomloop.cc\` overlay
- **F** — Toggle fullscreen
- **Esc** — Exit fullscreen or close the visualiser


## Copyright and licensing

You own everything you create in Doom Loop — tracks, mixes, and any audio you record. Doom Loop claims no rights over your work.

Tracks and mixes submitted to the Community library are shared under the [Creative Commons Attribution 4.0 International (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/) license, allowing anyone to listen, embed, remix, include them in mixes, and use recordings with attribution to the author.


## Privacy

Doom Loop does not use cookies, accounts, or personal tracking. To understand how many people use the app and which Community tracks and mixes are played most, it uses cookie-free [GoatCounter](https://www.goatcounter.com) analytics for anonymous page views and Community play counts (private track and mix names in your Library are never sent).


## Contributing

If you'd like to contribute to Doom Loop, please feel free to fork the repository and submit a pull request at [github.com/timpaul/doom-loop](https://github.com/timpaul/doom-loop).


`;
