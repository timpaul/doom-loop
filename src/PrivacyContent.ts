export const privacyMarkdown = `
# Privacy

Doom Loop is designed to collect as little data as possible. There are no accounts, no ads, and no cookies.

## Your tracks and mixes

Everything you create or save in your Library is stored locally in your browser (\`localStorage\`) on your own device. It is never uploaded to a server.

## Anonymous usage statistics

To understand roughly how many people use Doom Loop and which Community tracks and mixes are played most, this site uses [GoatCounter](https://www.goatcounter.com), an open-source, privacy-focused analytics tool:

- **No cookies** and no persistent tracking identifiers.
- **No personal data** or IP addresses are stored.
- **Private names stay private**: play counts only record the names and IDs of public Community tracks and mixes. Tracks and mixes you create in your own Library are only counted generically as custom plays — their names are never sent.
- **Local & offline**: analytics are disabled in local development and fail silently if you are offline or using an ad blocker.

## Opting out

You can disable anonymous usage statistics on this device at any time by visiting [doomloop.cc/#/?no-track=1](https://doomloop.cc/#/?no-track=1) (or re-enable them with [?no-track=0](https://doomloop.cc/#/?no-track=0)). That sets a single local opt-out flag (\`skipgc\`) in your browser so GoatCounter is not loaded on your device.

## Hosting and fonts

Doom Loop is hosted as a static site on [GitHub Pages](https://pages.github.com/) and loads the \`Questrial\` typeface from Google Fonts.

## Questions

If you have any questions about privacy, you can reach out via [timpaul.co.uk](https://www.timpaul.co.uk) or open an issue at [github.com/timpaul/doom-loop](https://github.com/timpaul/doom-loop).
`;
