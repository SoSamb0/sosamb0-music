SoSamb0 Music 2.0 finds music by how it sounds, comes to Linux, plays more formats and has a simpler interface.

## New

**AudioMuse-AI**

Works with [AudioMuse-AI](https://github.com/NeptuneHub/AudioMuse-AI) on your server, through the Navidrome plugin or directly with a token (Settings → AudioMuse-AI).

- Track radio and endless play pick songs by how they sound.
- Similar by sound for the playing song.
- Search by description: "calm piano at night", "sad hard rock male vocal".
- For you: a mix from your listening history.
- Mood tiles on Home, with a genre choice.

**Linux (beta)**

- AppImage and .deb.
- Bit-perfect output to your DAC.

**Android Auto (beta)**

- Works without opening the app on the phone.
- Picks up where you left off when the car starts.
- AudioMuse in the car: similar by sound, For you, moods.
- Voice search by description.

**Also**

- Opus, Monkey's Audio (APE) and DSD.
- Simpler interface.

## Bug fixes

- A network drop no longer stops the track or a download.
- If the chosen headphones are not connected, music plays on the connected ones instead of showing an error.
- Navidrome 0.64 and newer: downloaded tracks are recognised again.
- Android, bit-perfect: the phone's volume buttons now work with USB-C earphones and DACs that have no volume control of their own.
- Android Auto no longer asks to open the app on the phone, and playlists in the car are no longer empty.
- Linux: smoother on NVIDIA graphics.

## Download

- Windows 10 / 11: `SoSamb0-Music-2.0.0-setup.exe`
- Android 8.0+: `SoSamb0-Music-2.0.0-arm64.apk`
- Linux (x86-64, beta): `SoSamb0-Music-2.0.0-x86_64.AppImage` or `SoSamb0-Music-2.0.0-amd64.deb`

Windows may show "Windows protected your PC": click More info → Run anyway. On Ubuntu 22.04 or newer the AppImage needs FUSE 2 (`sudo apt install libfuse2t64`).
