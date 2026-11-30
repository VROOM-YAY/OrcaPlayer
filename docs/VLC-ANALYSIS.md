# How VLC was analysed, and what OrcaPlayer took from it

OrcaPlayer is a new program. It contains no VLC source code, artwork, or binaries. VLC was studied
to learn **what a full media player has to do**. All of OrcaPlayer's code, icons and equalizer
values were written for this project.

Target: VLC 3.0.24 (64-bit), installed at `C:\Program Files\VideoLAN\VLC`.
Tools: Reverse Engineer Anything (REA) for PE imports, exports and directory inspection, plus a
string scan and a plugin folder listing. VLC was not run, and no code was decompiled.

## What the binaries show

| Finding | Evidence | Type |
| --- | --- | --- |
| `vlc.exe` is a thin launcher. From libvlc it imports only 7 functions, such as `libvlc_new`, `libvlc_add_intf` and `libvlc_playlist_play`. | PE imports, `ev_7ade1306…` | Observed |
| `libvlc.dll` exposes 316 functions, grouped into audio, video, media, media list, media player, discovery, renderer and VLM areas. | PE exports, `ev_579ff028…` | Observed |
| The install holds 843 files. Features are separate plugin modules in 29 groups, such as `access`, `demux`, `codec`, `audio_filter`, `video_filter` and `gui`. | Directory inspection, `ev_e1ffa1d6…`, and folder listing | Observed |
| The interface is itself a plugin (`gui/libqt_plugin.dll`, about 17 MB), so it is separate from the engine. | Folder listing | Observed |
| `libvlccore.dll` holds about 110 hotkey option names (`key-*`), which give a list of user-facing actions. | String scan | Observed |
| Media flows from access to demux to decode to filters to output. | Inferred from module group names, not traced at run time | Inferred |

## Design decisions that followed

- **Keep the layering.** A small shell (`main.js`) sits on a media core (`media.js`), with a separate
  engine and interface, like VLC's launcher, core and GUI plugin.
- **Use FFmpeg for breadth.** VLC's `codec` and `demux` plugins are replaced by FFmpeg, so OrcaPlayer
  does not depend on VLC being installed.
- **Cut the menus.** VLC's Qt interface has 8 top-level menus and many tabbed dialogs. OrcaPlayer has
  one labelled bar and plain-language panels.

## Feature comparison

| VLC capability (source) | OrcaPlayer |
| --- | --- |
| Play, pause, stop, seek, rate, frame step (`libvlc_media_player_*`) | Yes |
| Playlist, shuffle, repeat (`libvlc_media_list_*`) | Yes: Queue, plus M3U and PLS |
| Open file, folder, network stream | Yes |
| Most audio and video formats (`demux`, `codec`) | Yes, through FFmpeg |
| Audio track switching (`libvlc_audio_set_track`) | Yes |
| 10-band equalizer with presets (`libvlc_audio_equalizer_*`) | Yes, with its own bands and presets |
| Volume above 100%, audio delay, output device | Yes, though audio delay is positive only |
| Volume normalisation (`normvol`, `compressor`) | Yes: "Even out loud and quiet parts" |
| Subtitle files, embedded text subtitles, delay (`libvlc_video_set_spu*`) | Yes |
| Picture-based subtitles (PGS, VobSub) | **No**: listed but disabled |
| Aspect ratio, zoom, rotate, flip, colour adjust (`adjust`, `transform`) | Yes |
| Deinterlace (`deinterlace`) | Yes |
| Snapshot (`libvlc_video_take_snapshot`) | Yes |
| A-to-B loop, chapters, resume | Yes |
| Convert (`stream_out`) | Partly: MP4, MP3 and FLAC presets |
| Media information and statistics | Yes |
| Audio visualisation (`visualization`) | Yes: one monochrome spectrum |
| Numbered bookmarks (`key-set-bookmark*`) | **No** |
| DVD and Blu-ray menus (`dvdnav`, `libbluray`) | **No** |
| Capture devices, screen capture (`dshow`, `screen`) | **No** |
| Streaming out, Chromecast, VLM (`stream_out`, `libvlc_vlm_*`) | **No** |
| Network discovery: UPnP, SAP, SMB (`services_discovery`) | **No** |
| 360° video, skins, Lua extensions, teletext | **No** |
| Rich ASS subtitle styling | **No**: text is shown, styling is dropped |
| Surround output | **No**: converted streams are mixed down to stereo |
