# Hearth

Hearth turns a TV connected to a computer into a shared media screen. Scan the on-screen QR code with a phone on the same local network to queue videos, music, photos, web pages, and slide decks. Use it for background music at home, a photo rotation, or scheduled playback on a shared display.

![Hearth on a TV and phone, with a screensaver on the TV and music controls on the phone](docs/images/hearth-banner.png)

- Control playback from your phone’s browser, including the queue, volume, and playback order.
- Save reusable playlists and schedule them in daily time slots.
- Play back saved media locally and rotate screensavers when the display is idle or playing audio.

**Published installers are macOS only for now** (Apple Silicon and Intel). The codebase still has Windows and Linux packaging scripts for later; those platforms are not offered as supported downloads yet.

<a href="https://buymeacoffee.com/jurekpolok"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy me a coffee" width="170"></a>

## From phone to TV

### Pair your phone

Scan the QR code on the TV or enter the four-digit code on your phone.

![The TV pairing screen beside the phone’s four-digit code entry](docs/images/pairing.png)

### Queue and play

Add an item from your phone, then manage what plays next while the video stays on the TV.

![A video on the TV beside the phone queue, with the current video selected above the next item](docs/images/queue-and-playback.png)

*Screenshots show a demo room. The garden clip comes from the [MDN video example](https://interactive-examples.mdn.mozilla.net/pages/tabbed/video.html).*

## Quick start

With [Node.js 24](https://nodejs.org/) installed, run these commands from the repository.

```bash
npm ci
npm start
```

Hearth opens in a window. Scan the pairing QR code with a phone on the same network. Use **Queue** to add media and **Library** to manage playlists, files, and screensavers.

**Network:** use Hearth on a trusted local network and keep its port off the public internet. Anyone on that network who has the pairing code (or a paired phone) can control the TV.

For high-resolution downloads when running from source, install FFmpeg on your `PATH` or run `npm run ffmpeg:build` with the build tools below.

## Build a macOS installer

Build on a Mac. Packaging compiles the pinned FFmpeg release once per architecture and bundles it, so installer users can save high-resolution videos without a separate setup step. The first build needs network access and the Xcode Command Line Tools.

```bash
npm ci
npm run dist:mac -- --arm64   # Apple Silicon
npm run dist:mac -- --x64     # Intel
```

The Mac build is unsigned. The first time you open it, use the Open button in the system warning (or right-click the app and choose Open). Opening it once adds a login item. A disk image cannot launch the app by itself.

`npm start` is for development. It opens a window and does not register a login item or take over the screen.

## Set up a dedicated TV computer

1. Sign in automatically, and leave the session unlocked on the TV.
2. Allow Hearth on private networks. It listens on port 4737, and on the next free port up to 4757 if that one is taken.
3. Connect the phone to the same network and scan the setup QR code, or type the address shown next to it. Hearth shows the computer’s `.local` name when it resolves on the network. Set the Wi-Fi name from the TV gear or **Room** to show it beside the QR code.

The first launch prepares the video engine (yt-dlp). Tap **Add** in **Queue** or in a playlist and paste a link. A video can start from the network as soon as the link resolves. Hearth saves the best available resolution in the background and uses the file on the next play. The installer includes FFmpeg to combine separate video and audio tracks. Pictures are saved at their original size and quality. If YouTube asks for a sign-in, enter the path to a Netscape `cookies.txt` on the TV computer under **Room → Video engine**. That file can hold login cookies — keep it private. PowerPoint needs LibreOffice on the computer. PDF, HTML, and pictures do not.

**Downloads:** only save media you have the right to save. Site terms of service may still restrict downloading even when you can play the stream in a browser.

Queue looping is on by default. Tap the loop icon on the item row or in **Now** to repeat that item. **Next** still moves to the next item in the queue. **Stop playback** brings up the idle screen.

During audio, the TV shows the track title, artist, and elapsed and total time in the top-right corner. To use a music video as the audio track, open its actions on the phone and select **Play as audio**.

**Queue → Playback** shows what is on the TV, then anything else waiting in the queue. Tap **Add** to paste a link, upload a file, or choose a saved playlist or file. Drag the handle to reorder an item or a whole playlist. Tap the handle or use the action menu to move an entry earlier or later. The action menu also lets you set how long an item stays on screen. Additions leave the original playlists alone.

After swiping away a queue item or playlist, tap **Undo** within ten seconds to put it back. Playback continues from whatever is currently on the TV.

Tap **Guest QR** in Queue to invite someone on the same network. They can scan the code on your phone to add links without interrupting playback. The invite expires after an hour, or sooner if you tap **End guest access**. Playback controls, the Library, and Room settings require regular pairing.

In **Queue → Schedule**, add a start time, end time, and content for each daily slot. Times follow the TV computer’s clock. An end time earlier than the start runs into the next day. Slots can touch but cannot overlap. A slot can loop until its end, when the next slot takes over or the TV goes idle.

In **Room → Quiet hours**, turn on **Daily blackout** and set a start and end time. Overnight windows such as 23:00–07:00 are supported. Hearth pauses playback and blacks out the TV while keeping the computer awake so the phone remote stays connected. Tap **Wake now** to end the current blackout early. Hearth plays the active scheduled slot when the blackout ends, or resumes interrupted playback when no slot takes over.

On macOS, the display can sleep according to system settings during Quiet hours. Hearth requests display wake at the end of the blackout. For unattended operation, use a dedicated Mac with its session kept unlocked. If macOS locks the session, its Lock Screen requires an unlock before Hearth is visible again.

Use **Library → Files** to save media for later. **Uploaded** holds files from the phone. **Saved from links** holds what Hearth downloaded. Search by title or filter by media type here or when choosing saved media for the queue. Use **Add to…** on a file to put it in the queue, a playlist, or a screensaver rotation.

In **Library → Playlists**, open a playlist and use **Add** to paste a link or choose a file. Choose **Screensavers** for visuals shown during audio from that playlist. Use **Library → Screensavers** for the rotation when the TV is idle. Screensaver videos play muted. Five built-in scenes play when a screensaver list is empty, and **Use** adds one to that list.

Use **Library → Downloads** on your phone to see what’s saving, what needs attention, and what’s already on the Mac. You can save a new link, cancel a copy in progress, or retry a failed copy. Canceling or failing to save a copy leaves an available stream playing. Hearth can prepare another video for playback while a copy saves in the background. If the Mac is low on space, free space in **Library → Files**, then retry in **Downloads**.

Open an item’s action menu to set how long it stays on screen. Set **Seconds on screen** for pictures and pages. For a page that should stay up during regular playback, select **Hold on screen**. For a deck, set **Seconds per slide** and use **Slide overrides** for individual slides. For audio and video, set **Limit in seconds** or leave the field blank to play the full item.

When a deck is on the TV, open **Now** on your phone. Use **Previous slide**, **Next slide**, or **Go to slide**. Turn off **Auto-advance** to keep the current slide on screen while you present.

## Keys

Space pauses. Left and right seek. N and P skip. S stops playback. C opens TV settings. Up opens the queue. M mutes. Esc closes. Command-Shift-Q, or Ctrl-Shift-Q, quits.

If you lose access to a phone, open the **settings gear** on the TV. **Stop playback** returns to the idle screen. **Reset pairing** signs out all paired phones and replaces the code. Scan the new QR code with your replacement phone on the same network.

## Data

Hearth keeps the queue, the code, and downloaded files in the app data folder: `~/Library/Application Support/Hearth` on macOS. See [PRIVACY.md](PRIVACY.md) for what stays local and what network requests Hearth may make.

## Develop

```bash
npm ci
npm test
npm start
```

yt-dlp is fetched from the official releases for personal playback of videos you have the right to save.

## License

Hearth’s own code is available under the [MIT License](LICENSE). Third-party software and assets keep their own terms — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Installers include a standalone [FFmpeg](https://ffmpeg.org/) build under LGPL 2.1 or later. Its license, corresponding source archive, and build script are in the app’s `ffmpeg` resources directory.
