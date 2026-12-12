# Linux version — design

## Why

People who run their own Navidrome server are often on Linux. The app is Windows and Android only;
a Linux build puts it on their desktops too.

## Goals

- The desktop app runs on Linux with everything it does on Windows, except the Windows taskbar
  thumbnail buttons.
- Sound: normal mode through the system mixer (PipeWire / PulseAudio); "exclusive mode" opens the
  DAC directly, bypassing the mixer, for bit-perfect playback, judged by the same rules as on Windows.
- The server password is kept in the system keyring (Secret Service: GNOME Keyring, KWallet). No
  keyring: the app asks for the password, as it does now before one is saved.
- Two downloads: an AppImage, which updates itself from inside the app as Windows does, and a .deb
  for Ubuntu / Debian, for which the app announces a new version with a link instead.
- Discord status works on Linux.
- Interface texts name Linux where they now say Windows (mixer, password storage); the client name
  the server sees is "SoSamb0 Music Linux".

## Non-goals

Flatpak, AUR and other package stores (later, if asked). iOS.

## Approaches

The sound output was the one real choice:

1. **ALSA directly** (chosen). The `default` device goes through PipeWire / PulseAudio like any
   ALSA app; exclusive mode opens the DAC's `hw:` device at the track's own rate and format. Same
   shape as the existing WASAPI and AAudio backends, so the engine, fades, position reporting and
   the bit-perfect verdict carry over unchanged.
2. A cross-platform library (cpal). Less code, but it hides the format and device details that
   bit-perfect needs, and the other two backends are hand-written anyway.
3. PipeWire's own API. Native on new systems, but not on older ones with PulseAudio only, and no
   simpler path to the hardware.

## Build and test

Built and tested in WSL (Ubuntu inside Windows, with its own display and sound). The user installs
WSL (an administrator command and a restart). The release script builds the Linux packages next to
the Windows installer and the APK.

## Left to the builder

Library choices for the keyring and the Discord socket, AppImage self-update mechanics, device
naming in the interface.
