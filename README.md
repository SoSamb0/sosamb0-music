<p align="center">
  <img src="branding/logo.svg" width="96" alt="SoSamb0 Music logo" />
</p>

<h1 align="center">SoSamb0 Music</h1>

<p align="center">
  A clean, hi-fi music player for your own <a href="https://www.navidrome.org/">Navidrome</a> server.<br />
  Windows, Linux and Android.
</p>

<p align="center">
  <a href="https://github.com/SoSamb0/sosamb0-music/releases/latest"><b>Download the latest version</b></a>
</p>

<p align="center">
  <img src="docs/screenshots/home.png" alt="Home screen with mixes and recently played albums" width="900" />
</p>

## Why SoSamb0 Music

<p align="center">
  <b>Bit-perfect sound</b> · <b>8,800+ headphone profiles</b> · <b>Word-by-word lyrics</b> · <b>Smart playlists</b><br />
  <b>Offline</b> · <b>Android Auto</b> · <b>Free and open source</b> · <b>3 MB installer</b>
</p>

### Sound, exactly as recorded

- **Bit-perfect output.** Your DAC gets the exact samples from the file: WASAPI exclusive mode on Windows, ALSA straight to the DAC on Linux, USB DAC on Android 14+.
- **See the whole signal path.** The app shows every step from file to DAC and says plainly whether playback is bit-perfect right now.
- **No hidden transcoding.** In original quality, files come from your server untouched: FLAC, ALAC, WAV, APE, WavPack, hi-res included. On mobile data you can pick a lighter quality.
- **Gapless albums, crossfade and ReplayGain.** Albums play without pauses between tracks, and quiet and loud tracks play at the same level.

### An equalizer that knows your headphones

- **8,800+ AutoEQ profiles.** Find your headphone model and the sound is corrected for it in one click.
- **10-band and parametric EQ** with presets, your own presets and a live spectrum.
- **Each device remembers its sound.** Headphones, speakers and DACs keep their own equalizer.
- **Effects:** bass boost, crossfeed for headphones, stereo width and a limiter. Everything is bypassed when off.

### Your music, beautifully

- **Synced lyrics, word by word,** with translation and romanization for Japanese, Chinese and Korean.
- **Smart playlists** built from rules (genre, year, rating, quality, how often and when you listened). They update themselves and are saved on your server.
- **Full-screen player** with a spinning record, live visualizers and colors taken from the cover.
- **Year in music** recap and listening stats.

### Made for every day

- **Offline:** download albums and playlists to listen without internet.
- **Endless playback:** when the queue ends, similar tracks keep playing.
- **Continue on another device** from the same second, and **control the computer from your phone**.
- **Play on speakers and TVs** (DLNA), internet radio, sleep timer, mini player.
- **Android Auto,** media keys, global hotkeys and Discord status.
- **Light and private.** A native Rust engine, a 3 MB installer, no ads, no accounts and no tracking.
- **English and Russian** interface. Updates install from inside the app.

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
| Linux (x86-64) | `SoSamb0-Music-<version>-x86_64.AppImage` or `SoSamb0-Music-<version>-amd64.deb` |
| Android 8.0+ (64-bit) | `SoSamb0-Music-<version>-arm64.apk` |

**Windows.** Run the installer. If Windows shows "Windows protected your PC", click **More info → Run anyway**. The app isn't signed with a paid certificate yet.

**Linux.** The AppImage runs on most distributions: make it executable (`chmod +x SoSamb0-Music-*.AppImage`) and start it; it updates itself. If it doesn't start on Ubuntu 22.04 or newer, install FUSE 2 (`sudo apt install libfuse2t64`, or `libfuse2` on 22.04). On Debian, Ubuntu and Mint you can install the `.deb` instead (`sudo apt install ./SoSamb0-Music-*.deb`); it gets updates from the release page. The password for the play history is kept in the desktop keyring (GNOME Keyring or KWallet). For bit-perfect, the sound server (PipeWire or PulseAudio) must not be using the DAC: the app says so when it is.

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

Android: `scripts/android-build.ps1`. Linux, inside WSL (Ubuntu 24.04): `scripts/linux-build.sh`. Everything at once: `scripts/build-all.ps1`.

**Sound path**

```
HTTP/cache → symphonia decode → f64 → [ReplayGain] → [resample] → [crossfade]
           → [DSP] → lock-free ring → output thread → [volume/dither] → WASAPI / AAudio
```

Every stage in brackets is skipped entirely when it is idle. The stream is requested with `format=raw`, so the server never transcodes. In exclusive mode the device switches to each track's rate. With processing, ReplayGain and software volume idle, the DAC receives the samples stored in the file. Tests prove it: `deck::tests::file_to_device_is_bit_perfect` and `convert::tests::*_is_bit_exact`.

**Translations.** Interface texts are written in Russian with `t('…')`. English is in `src/lib/i18n/en.json`. `node scripts/i18n-check.mjs` lists anything untranslated.

</details>

## License

[MIT](LICENSE). Free to use, change and share.
