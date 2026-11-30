'use strict';
// Subtitle renderer. Everything arrives as SRT text; drawing them ourselves allows delay, size and position control.
function parseTime(s) {
  const m = /(?:(\d+):)?(\d+):(\d+)[,.](\d+)/.exec(s);
  if (!m) return 0;
  return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4]}`);
}

function parseSrt(text) {
  const cues = [];
  const blocks = text.replace(/^﻿/, '').replace(/\r/g, '').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n');
    const at = lines.findIndex((l) => l.includes('-->'));
    if (at < 0) continue;
    const [a, b] = lines[at].split('-->');
    const body = lines.slice(at + 1).join('\n').replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').replace(/\\N/g, '\n').trim();
    if (body) cues.push({ start: parseTime(a), end: parseTime(b), text: body });
  }
  return cues.sort((x, y) => x.start - y.start);
}

class Subtitles {
  constructor(el) {
    this.el = el;
    this.cues = [];
    this.delay = 0;
    this.shown = null;
  }

  set(text) { this.cues = text ? parseSrt(text) : []; this.shown = null; this.el.textContent = ''; return this.cues.length; }
  clear() { this.set(''); }

  update(time) {
    const t = time - this.delay;
    let lo = 0;
    let hi = this.cues.length - 1;
    let found = [];
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.cues[mid].start <= t) lo = mid + 1; else hi = mid - 1;
    }
    for (let i = hi; i >= 0 && i > hi - 6; i -= 1) if (this.cues[i].end > t) found.unshift(this.cues[i]);
    const text = found.map((c) => c.text).join('\n');
    if (text !== this.shown) {
      this.shown = text;
      this.el.textContent = '';
      if (text) {
        const line = document.createElement('span');
        line.textContent = text;
        this.el.append(line);
      }
    }
  }
}

window.Subtitles = Subtitles;
