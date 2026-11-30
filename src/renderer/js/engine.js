'use strict';
// Playback engine. "direct" hands the file to the browser's decoders; "remux" and "transcode"
// feed FFmpeg's fragmented MP4 output through Media Source Extensions, which keeps real
// timestamps, the full duration, buffered seeking and back-pressure on the FFmpeg process.
const MSE_AHEAD_SECONDS = 60;
const MSE_BEHIND_SECONDS = 20;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Engine extends EventTarget {
  constructor(video, server) {
    super();
    this.video = video;
    this.server = server;
    this.media = null;
    this.mode = null;
    this.audioOrd = 0;
    this.deinterlace = false;
    this.ms = null;
    this.sb = null;
    this.feedId = 0;
    this.abort = null;
    this.objectUrl = null;
    this.seekTimer = null;
    video.addEventListener('error', () => this._onError());
    setInterval(() => this._nudge(), 500);
  }

  get time() { return this.video.currentTime || 0; }
  get duration() { return this.media ? this.media.duration : 0; }
  get seekable() { return !!this.media && this.media.duration > 0; }

  _url(endpoint, params = {}) {
    const q = new URLSearchParams({ t: this.server.token, input: this.media.input, ...params });
    return `${this.server.base}/${endpoint}?${q}`;
  }

  artUrl() { return this.media && this.media.hasArt ? this._url('art') : null; }

  async load(media, { start = 0, audioOrd = 0, mode = media.mode, autoplay = true } = {}) {
    this.unload();
    this.media = media;
    this.mode = mode;
    this.audioOrd = audioOrd;
    this.autoplay = autoplay;
    const v = this.video;
    if (mode === 'direct') {
      v.crossOrigin = 'anonymous';
      v.src = this._url('file');
      v.addEventListener('loadedmetadata', () => { if (start > 0) v.currentTime = start; }, { once: true });
    } else {
      await this._openMse(start);
    }
    if (autoplay) v.play().catch(() => {});
  }

  unload() {
    this.feedId += 1;
    clearTimeout(this.seekTimer);
    if (this.abort) this.abort.abort();
    this.abort = null;
    this.sb = null;
    this.ms = null;
    this.media = null;
    const v = this.video;
    v.removeAttribute('src');
    v.load();
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
  }

  async _openMse(start) {
    const v = this.video;
    const ms = new MediaSource();
    this.ms = ms;
    v.removeAttribute('crossorigin');
    this.objectUrl = URL.createObjectURL(ms);
    v.src = this.objectUrl;
    await new Promise((r) => ms.addEventListener('sourceopen', r, { once: true }));
    if (this.ms !== ms) return;
    ms.duration = this.media.duration > 0 ? this.media.duration : Infinity;
    const codecs = [this.media.video ? 'avc1.640033' : '', this.media.audio.length ? 'mp4a.40.2' : ''].filter(Boolean).join(',');
    this.sb = ms.addSourceBuffer(`video/mp4; codecs="${codecs}"`);
    this.sb.mode = 'segments';
    v.currentTime = start;
    this._feed(start);
  }

  _sbDone() {
    const sb = this.sb;
    if (!sb || !sb.updating) return Promise.resolve();
    return new Promise((r) => sb.addEventListener('updateend', r, { once: true }));
  }

  async _remove(from, to) {
    await this._sbDone();
    if (this.sb && to > from) { this.sb.remove(from, to); await this._sbDone(); }
  }

  _ahead() {
    const b = this.sb ? this.sb.buffered : null;
    const t = this.video.currentTime;
    if (b) for (let i = 0; i < b.length; i += 1) if (t >= b.start(i) - 0.5 && t <= b.end(i)) return b.end(i) - t;
    return 0;
  }

  async _feed(target) {
    this.feedId += 1;
    const id = this.feedId;
    const live = () => id === this.feedId && this.sb;
    if (this.abort) this.abort.abort();
    const abort = new AbortController();
    this.abort = abort;
    this._emit('buffering', true);
    try {
      const copy = this.mode === 'remux';
      const start = copy ? await window.orca.seekPoint(this.media.input, target) : target;
      if (!live()) return;
      await this._sbDone();
      if (!live()) return;
      const end = this.sb.buffered.length ? this.sb.buffered.end(this.sb.buffered.length - 1) : 0;
      if (end > 0) await this._remove(0, Infinity);
      if (!live()) return;
      if (this.ms.readyState === 'open') this.sb.abort();
      if (this.media.duration > 0 && this.ms.duration < this.media.duration) this.ms.duration = this.media.duration;
      this.sb.timestampOffset = start;

      const params = { start: start.toFixed(3), mode: this.mode, audio: this.audioOrd };
      if (this.deinterlace) params.deint = '1';
      const response = await fetch(this._url('stream', params), { signal: abort.signal });
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (!live()) { reader.cancel().catch(() => {}); return; }
        if (done) break;
        await this._append(value, live);
        if (!live()) { reader.cancel().catch(() => {}); return; }
      }
      await this._sbDone();
      if (live() && this.ms.readyState === 'open') this.ms.endOfStream();
    } catch (e) {
      if (e.name !== 'AbortError' && id === this.feedId) this._emit('stream-error', e.message);
    }
  }

  async _append(chunk, live) {
    while (live() && this._ahead() > MSE_AHEAD_SECONDS) await sleep(250);
    for (let attempt = 0; live(); attempt += 1) {
      await this._sbDone();
      if (!live()) return;
      const t = this.video.currentTime;
      const b = this.sb.buffered;
      if (b.length && b.start(0) < t - MSE_BEHIND_SECONDS - 10) await this._remove(0, t - MSE_BEHIND_SECONDS);
      if (!live()) return;
      try {
        this.sb.appendBuffer(chunk);
        await this._sbDone();
        return;
      } catch (e) {
        if (e.name !== 'QuotaExceededError' || attempt > 240) throw e;
        await this._remove(0, Math.max(0, t - 2));
        await sleep(500);
      }
    }
  }

  _isBuffered(t) {
    const b = this.video.buffered;
    for (let i = 0; i < b.length; i += 1) if (t >= b.start(i) && t < b.end(i) - 0.1) return true;
    return false;
  }

  seek(t) {
    if (!this.media) return;
    const limit = this.media.duration > 0 ? Math.max(0, this.media.duration - 0.1) : Infinity;
    const target = Math.max(0, Math.min(t, limit));
    if (this.mode === 'direct' || this._isBuffered(target)) { clearTimeout(this.seekTimer); this.video.currentTime = target; return; }
    if (!this.seekable) return;
    this.video.currentTime = target;
    clearTimeout(this.seekTimer);
    this.seekTimer = setTimeout(() => this._feed(target), 120);
  }

  // Small gaps at a segment start (audio priming, keyframe alignment) would stall Media Source playback.
  _nudge() {
    const v = this.video;
    if (!this.sb || v.seeking && v.readyState > 1 || v.readyState > 2) return;
    const b = v.buffered;
    for (let i = 0; i < b.length; i += 1) {
      const gap = b.start(i) - v.currentTime;
      if (gap > 0 && gap < 1.5) { v.currentTime = b.start(i) + 0.01; return; }
    }
  }

  // Switching audio tracks or filters needs FFmpeg, so a directly played file moves to the stream path.
  async reconfigure({ audioOrd = this.audioOrd, deinterlace = this.deinterlace }) {
    if (!this.media) return;
    const media = this.media;
    const start = this.time;
    const wasPaused = this.video.paused;
    const mode = deinterlace ? 'transcode' : media.canCopyVideo || !media.video ? 'remux' : 'transcode';
    this.deinterlace = deinterlace;
    await this.load(media, { start, audioOrd, mode, autoplay: !wasPaused });
  }

  async _onError() {
    if (!this.media || !this.video.error) return;
    const start = this.time;
    if (this.mode === 'transcode') { this._emit('stream-error', 'This media could not be decoded.'); return; }
    this._emit('fallback', this.mode);
    await this.load(this.media, { start, audioOrd: this.audioOrd, mode: 'transcode', autoplay: this.autoplay });
  }

  _emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
}

window.Engine = Engine;
