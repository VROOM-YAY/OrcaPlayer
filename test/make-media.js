'use strict';
// Generates small synthetic clips that exercise each playback path. All content is test patterns.
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const ffmpeg = require('ffmpeg-static');

const dir = path.join(__dirname, 'media');
fs.mkdirSync(dir, { recursive: true });
const out = (n) => path.join(dir, n);
const run = (...args) => execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
const LEN = '40';
const vid = ['-f', 'lavfi', '-i', `testsrc2=s=1280x720:r=30:d=${LEN}`];
const tone = (f) => ['-f', 'lavfi', '-i', `sine=frequency=${f}:sample_rate=48000:d=${LEN}`];

const srt = `1
00:00:01,000 --> 00:00:06,000
Hello from the <i>orca</i> pod

2
00:00:20,000 --> 00:00:30,000
Second line, after a seek
`;
fs.writeFileSync(out('side.srt'), srt);
fs.writeFileSync(out('sidecar.srt'), srt);

const chapters = `;FFMETADATA1
title=Direct Clip
artist=Test Pod
[CHAPTER]
TIMEBASE=1/1000
START=0
END=15000
title=Opening
[CHAPTER]
TIMEBASE=1/1000
START=15000
END=40000
title=Ending
`;
fs.writeFileSync(out('meta.txt'), chapters);

// Direct path: H.264 + AAC in MP4, with chapters and a matching sidecar subtitle.
run(...vid, ...tone(440), '-i', out('meta.txt'), '-map', '0:v', '-map', '1:a', '-map_metadata', '2', '-map_chapters', '2', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '60', '-c:a', 'aac', out('sidecar.mp4'));
// Remux path: H.264 video can be copied, AC-3 audio cannot play natively, MKV container.
run(...vid, ...tone(330), '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '90', '-c:a', 'ac3', out('remux-h264-ac3.mkv'));
// Transcode path: HEVC video, two audio tracks, embedded text subtitles.
run(...vid, ...tone(220), ...tone(880), '-i', out('side.srt'), '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3:s', '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=none', '-c:a', 'ac3', '-c:s', 'srt', '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn', '-metadata:s:s:0', 'language=eng', out('transcode-hevc-2audio.mkv'));
// Legacy: MPEG-4 Part 2 + MP3 in AVI.
run(...vid, ...tone(550), '-map', '0:v', '-map', '1:a', '-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'libmp3lame', out('legacy.avi'));
// Audio only: native FLAC, and WMA, which needs conversion.
run(...tone(660), '-metadata', 'title=Tone', '-metadata', 'artist=Test Pod', '-c:a', 'flac', out('audio.flac'));
run(...tone(770), '-c:a', 'wmav2', out('audio.wma'));
fs.writeFileSync(out('broken.mp4'), 'this is not a video');
fs.rmSync(out('meta.txt'));
fs.rmSync(out('side.srt'));
console.log('Test media written to', dir);
