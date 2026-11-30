# OrcaPlayer

A black and white media player for Windows, macOS and Linux. It plays almost anything, and every control says what it does.

## Using it

Drop a file or folder on the window, or choose **Open files**. Everything else is on one bar:

| Button | What it's for |
| --- | --- |
| **Queue** | What plays next: add, reorder, shuffle, repeat |
| **Sound** | Audio language, equalizer, speakers |
| **Picture** | Shape, rotation, colour |
| **Subtitles** | Choose, resize, fix timing |
| **1×** | Playback speed |
| **…** | Snapshot, section loop, mini player, media info, convert, settings |
| **Lock** | Hides everything but the video and ignores clicks and keys. Move the mouse and click the pill twice, or press `K` twice, to unlock |

Double-click the left or right side of the picture to go back or forward 10 seconds. Keep clicking
the same side to skip further. Double-clicking the middle still goes full screen.

Press `?` in the app for all keyboard shortcuts.

## Running from source

```bash
npm install
```

```bash
npm start
```

`npm start` builds the native window (`src-tauri`, Rust + Tauri v2) and opens it on `src/renderer`, so
interface changes only need a restart. You need [Rust](https://rustup.rs), plus on Windows the Visual Studio
C++ Build Tools and the WebView2 Runtime (built into Windows 11), on Linux the WebKitGTK 4.1 development
packages, on macOS Xcode's command line tools.

## Testing

`npm test` launches the real app and checks playback, seeking, subtitles and input.

```bash
npm run test:media
```

```bash
npm test
```

`npm run test:extras` covers conversion, links, the section loop, deinterlace and the mini player.

```bash
npm run test:extras
```

## Building

```bash
npm run dist
```

This produces `OrcaPlayer Setup.exe` in `dist` (Windows). On Linux `npm run dist:linux` makes a `.deb`
and `.rpm`, on macOS `npm run dist:mac` makes a `.dmg`. `.github/workflows/build.yml` builds all of them
on GitHub and fails if any setup is over 100 MB.

OrcaPlayer is not an Electron app. On Windows, electron-builder is used only for the installer target:
`build/replace-electron.js` swaps the packaged Electron files for `build/host` (the native window) and
FFmpeg before compression. The app uses the system's own web engine (WebView2 on Windows, WKWebView on
macOS, WebKitGTK on Linux) instead of shipping a copy of Chromium, which keeps the setups small. On Linux,
the menu entry first checks that WebKitGTK is installed and offers its download page if not.

## How it works

| Path | Used for | How |
| --- | --- | --- |
| Direct | MP4, WebM, MP3, FLAC and similar | WebView2 decodes the file |
| Remux | H.264 in MKV, AVI or TS, or audio that needs converting | FFmpeg copies the video and repackages it |
| Transcode | HEVC, MPEG-4, MPEG-2 and others | FFmpeg re-encodes on the fly, on the GPU if available |

The native window (`src-tauri`, Rust) runs FFmpeg and a local stream server on 127.0.0.1, and the
interface talks to it through `window.orca` (`src-tauri/src/bridge.js`). Remux and transcode output goes
through Media Source Extensions, which keeps real timestamps, seeking
and buffering. `docs/VLC-ANALYSIS.md` explains how VLC was studied and lists what is not included.

## Licensing

OrcaPlayer's own code has no license chosen yet. The bundled FFmpeg build is GPL, so anyone
distributing OrcaPlayer must follow FFmpeg's license terms. Choose a license before publishing.
