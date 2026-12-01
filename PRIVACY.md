# Privacy

Last updated: 1 December 2026

Hearth is a local desktop app. It does not create user accounts and does not send your queue, library, or saved media to a Hearth server.

## Publisher

Jurek Polok publishes Hearth. For questions about the app, use the email on the [GitHub profile](https://github.com/jurekpolok) or open a [repository issue](https://github.com/jurekpolok/hearth/issues).

The publisher does **not** receive your queue, library, pairing code, cookies file, uploads, or saved media. That data stays on your devices. Contacting the publisher cannot be used to read, change, or erase another person’s Hearth data, because there is no Hearth account or cloud copy to look up.

## What stays on your computer

On the TV computer, Hearth stores room settings, the pairing code, playlists, schedules, uploaded files, and saved downloads in the app data folder (`~/Library/Application Support/Hearth` on macOS). On a paired phone browser, Hearth keeps a pairing token in `localStorage` so the phone can reconnect.

Anyone who can open the phone UI with a valid code or token can control that room on the local network. Use **Reset pairing** on the TV if a phone should lose access.

If you point Hearth at a Netscape `cookies.txt` file for sites that require sign-in, that file stays on the TV computer. It can contain session credentials. Keep it private and remove it when you no longer need it.

## What leaves the computer

- **yt-dlp and media hosts** — when you add a link, Hearth (via yt-dlp) contacts that host to resolve and download media you asked for.
- **Weather (optional)** — when weather is shown, Hearth may call [Open-Meteo](https://open-meteo.com/) for forecasts and place search, and [geojs](https://www.geojs.io/) for an approximate place from the public IP address. Those services see the request needed for the lookup; the Hearth publisher does not receive a copy.
- **Software updates for the video engine** — Hearth downloads yt-dlp release binaries from GitHub when needed.

Hearth does not include advertising or product-analytics SDKs.

## Your choices

Delete the app data folder to remove local Hearth data on the TV computer. Clear the phone site’s data to remove the pairing token. Turn weather off or leave the city unset if you do not want weather lookups. For data held by Open-Meteo, geojs, GitHub, or a media host you contacted, use that service’s own privacy information.

## Changes

Material changes to this notice will be reflected in this file in the repository and in app releases that include it.
