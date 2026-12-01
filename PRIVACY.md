# Privacy

Last updated: 1 December 2026

Hearth is a local desktop app for a TV computer and phones on the same network. There is no Hearth cloud account and no remote Hearth service that stores your queue, library, or saved media. The publisher does not receive that content.

## Publisher

Jurek Polok publishes Hearth. For questions about the app, use the email on the [GitHub profile](https://github.com/jurekpolok) or open a [repository issue](https://github.com/jurekpolok/hearth/issues).

Contacting the publisher cannot be used to read, change, or erase another person’s Hearth data. The publisher has no login into your room and no cloud copy to look up.

## What stays on your devices

On the TV computer, Hearth stores room settings, the pairing code, playlists, schedules, uploaded files, and saved downloads in the app data folder (`~/Library/Application Support/Hearth` on macOS). That storage is only on that computer.

On a paired phone browser, Hearth keeps a pairing token in `localStorage` so the phone can reconnect. Anyone who can open the phone UI with a valid code or token can control that room on the local network. Use **Reset pairing** on the TV if a phone should lose access.

If you point Hearth at a Netscape `cookies.txt` file for sites that require sign-in, that file stays on the TV computer. It can contain session credentials. Keep it private and remove it when you no longer need it.

## Network requests the app may make

Hearth’s phone controls are served from the TV computer on your local network. Separately, the app may contact the wider internet when you use those features:

- **yt-dlp and media hosts** — when you add a link, Hearth (via yt-dlp) contacts that host to resolve and download media you asked for.
- **Weather (optional)** — when weather is shown, Hearth may call [Open-Meteo](https://open-meteo.com/) for forecasts and place search, and [geojs](https://www.geojs.io/) for an approximate place from the public IP address. Those services see the request (for example an IP address or coordinates). The Hearth publisher does not receive a copy.
- **Video engine binary** — Hearth may download yt-dlp release binaries from GitHub when needed.

Hearth does not include advertising or product-analytics SDKs.

## Your choices

Delete the app data folder to remove local Hearth data on the TV computer. Clear the phone site’s data to remove the pairing token. Turn weather off or leave the city unset if you do not want weather lookups. Requests to Open-Meteo, geojs, GitHub, or a media host follow that service’s own terms and privacy information; the Hearth publisher is not a middleman for those requests.

## Changes

Material changes to this notice will be reflected in this file in the repository and in app releases that include it.
