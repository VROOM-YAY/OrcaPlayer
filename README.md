# OrcaPlayer

A black-and-white media player for Windows, macOS and Linux. It plays almost anything, and every
control says what it does.

## What it looks like

The window is a black canvas with the video in the middle and a single white control bar at the
bottom. There is no sidebar, no playlist panel and no clutter — everything lives in one bar:

| Button | What it is for |
| --- | --- |
| **Queue** | What plays next: add, reorder, shuffle, repeat |
| **Sound** | Audio language, equalizer, speakers |
| **Picture** | Shape, rotation, colour |
| **Subtitles** | Choose, resize, fix timing |
| **1×** | Playback speed |
| **⋯** | Snapshot, section loop, mini player, media info, convert, settings |
| **Lock** | Hides everything but the video and ignores clicks and keys |

Double-click the left or right side of the picture to go back or forward 10 seconds. Keep clicking
the same side to skip further. Double-click the middle for full screen. Press `?` in the app for all
keyboard shortcuts.

## Features

- Plays MP4, WebM, MKV, AVI, MOV, TS and most other video containers, plus MP3, FLAC, WAV, M4A, OGG
  and other audio
- Subtitles with size and timing controls
- Queue, shuffle, repeat, section loop and mini player
- Snapshots, media info and on-the-fly conversion
- Lock mode for watching without touching anything
- Small installs: it uses the system web engine (WebView2, WKWebView, WebKitGTK) instead of shipping
  a whole Chromium

## How it plays things

| Path | Used for | How |
| --- | --- | --- |
| Direct | MP4, WebM, MP3, FLAC and similar | The system web engine decodes the file |
| Remux | H.264 in MKV, AVI or TS, or audio that needs converting | FFmpeg copies the video and repackages it |
| Transcode | HEVC, MPEG-4, MPEG-2 and others | FFmpeg re-encodes on the fly, on the GPU if available |

The native window (Rust + Tauri v2) runs FFmpeg and a local stream server on `127.0.0.1`. The
interface talks to it through `window.orca`.

## Install

The app is built from source; the build produces a normal installer for each system.

### Windows

Requires [Node.js 22+](https://nodejs.org), [Rust](https://rustup.rs) and the Visual Studio C++
Build Tools.

```powershell
git clone https://github.com/VROOM-YAY/OrcaPlayer.git
cd OrcaPlayer
npm install
npm run dist
```

This produces `dist\OrcaPlayer Setup.exe`. Run it to install:

```powershell
.\dist\OrcaPlayer Setup.exe
```

### macOS

Requires the Xcode command line tools (`xcode-select --install`), Node.js 22+ and Rust.

```bash
git clone https://github.com/VROOM-YAY/OrcaPlayer.git
cd OrcaPlayer
npm install
npm run dist:mac
open src-tauri/target/release/bundle/dmg/*.dmg
```

Drag **OrcaPlayer** onto **Applications**. The build is not notarised, so the first launch is
blocked by Gatekeeper. Right-click the app and choose **Open**, or clear the quarantine flag:

```bash
xattr -dr com.apple.quarantine "/Applications/OrcaPlayer.app"
```

### Linux

Requires Node.js 22+, Rust and the Tauri system libraries.

```bash
git clone https://github.com/VROOM-YAY/OrcaPlayer.git
cd OrcaPlayer
sudo apt install -y libwebkit2gtk-4.1-dev build-essential file libxdo-dev libssl-dev \
  libayatana-appindicator3-dev librsvg2-dev rpm
npm install
npm run dist:linux
```

Install the package:

```bash
sudo apt install ./src-tauri/target/release/bundle/deb/*.deb
# or
sudo dnf install ./src-tauri/target/release/bundle/rpm/*.rpm
```

## Run from source

```bash
npm install
npm start
```

`npm start` builds the native window (`src-tauri`, Rust + Tauri v2) and opens it on `src/renderer`,
so interface changes only need a restart.

## Test

```bash
npm run test:media   # writes a sample clip
npm test             # playback, seeking, subtitles, input
npm run test:extras  # conversion, links, section loop, deinterlace, mini player
```

## Project layout

| Path | What it holds |
| --- | --- |
| `src/renderer` | The player interface (HTML/CSS/JS) |
| `src-tauri` | Native window, FFmpeg pipeline and local stream server |
| `scripts` | Build, FFmpeg staging and packaging helpers |
| `test` | End-to-end tests |

## Licensing

OrcaPlayer's own code is MIT — see [LICENSE](LICENSE).

The bundled FFmpeg build is GPL, so anyone distributing OrcaPlayer must follow FFmpeg's licence
terms as well.
