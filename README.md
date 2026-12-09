<p align="center">
  <img src="branding/logo.svg" width="96" alt="SoSamb0 Music logo" />
</p>

<h1 align="center">SoSamb0 Music</h1>

<p align="center">
  A clean, hi-fi music player for your own <a href="https://www.navidrome.org/">Navidrome</a> server.<br />
  Windows and Android.
</p>

<p align="center">
  <a href="https://github.com/SoSamb0/sosamb0-music/releases/latest"><b>Download the latest version</b></a>
</p>

<p align="center">
  <img src="docs/screenshots/home.png" alt="Home screen with mixes and recently played albums" width="900" />
</p>

## Why SoSamb0 Music

- **Sound as it was recorded.** Lossless playback with gapless albums. Bit-perfect output to your DAC on Windows (WASAPI exclusive) and Android 14+ (USB DAC). The app shows the whole signal path, so you can see that nothing changes the sound.
- **An equalizer that knows your headphones.** Pick your model from 8,800+ AutoEQ profiles, or use the 10-band EQ and presets. Each device remembers its own sound.
- **Lyrics that follow the music.** Synced lyrics, word by word where available, with optional translation.
- **Smart playlists.** Rules like "loved, but not played this year" or "hi-res only" keep a playlist up to date by itself. It is saved on your server, so it shows up everywhere.
- **Your music, offline.** Download albums and playlists to listen without internet.
- **Made for every day.** Endless playback, a sleep timer, a year-in-music recap, a phone remote for the computer, media keys and Discord status. Android Auto support is included.
- **English and Russian** interface.

<table>
  <tr>
    <td><img src="docs/screenshots/now-playing.png" alt="Full-screen player with synced lyrics" /></td>
    <td><img src="docs/screenshots/album.png" alt="Album page" /></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/equalizer.png" alt="Equalizer with a headphone profile" /></td>
    <td><img src="docs/screenshots/signal-path.png" alt="Signal path showing bit-perfect playback" /></td>
  </tr>
</table>

## Install

You need a [Navidrome](https://www.navidrome.org/) server. Other servers with the Subsonic API mostly work too.

| Platform | Download |
| --- | --- |
| Windows 10 / 11 (64-bit) | `SoSamb0-Music-<version>-setup.exe` |
| Android 8.0+ (64-bit) | `SoSamb0-Music-<version>-arm64.apk` |

**Windows.** Run the installer. If Windows shows "Windows protected your PC", click **More info → Run anyway**. The app isn't signed with a paid certificate yet.

**Android.** Open the `.apk` on your phone. If asked, allow installing apps from your browser or file manager.

On first launch, enter your server address, username and password. Updates install from inside the app.

No server yet? Choose **Try the demo library** on the sign-in screen to look around.

## Privacy

The app talks to your server. It goes to the internet only for features you can turn off in Settings: lyrics from LRCLIB, artist photos from Deezer, line translation and Discord status. Your password is not stored. Only a token derived from it is kept on the device.

## Building from source

<details>
<summary>For developers</summary>

The interface is Tauri 2 + Svelte 5. The sound engine is native Rust.

```bash
npm install
npm run tauri dev      # run the desktop app
npm run dev            # interface only, in a browser, with a demo library (no sound)
npm run check          # type check
cd src-tauri && cargo test --lib
```

Android: `scripts/android-build.ps1`. Both versions at once: `scripts/build-all.ps1`.

**Sound path**

```
HTTP/cache → symphonia decode → f64 → [ReplayGain] → [resample] → [crossfade]
           → [DSP] → lock-free ring → output thread → [volume/dither] → WASAPI / AAudio
```

Every stage in brackets is skipped entirely when it is idle. The stream is requested with `format=raw`, so the server never transcodes. In exclusive mode the device switches to each track's rate. With processing, ReplayGain and software volume idle, the DAC receives the samples stored in the file. Tests prove it: `deck::tests::file_to_device_is_bit_perfect` and `convert::tests::*_is_bit_exact`.

**Translations.** Interface texts are written in Russian with `t('…')`. English is in `src/lib/i18n/en.json`. `node scripts/i18n-check.mjs` lists anything untranslated.

</details>
