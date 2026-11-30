'use strict';
// Sound chain: source -> delay -> preamp -> 10-band EQ -> leveler -> volume -> analyser -> output.
const EQ_BANDS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const EQ_PRESETS = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'More bass': [7, 6, 5, 3, 1, 0, 0, 0, 0, 0],
  'More treble': [0, 0, 0, 0, 0, 1, 3, 5, 6, 7],
  'Clear voices': [-3, -2, -1, 1, 3, 5, 5, 3, 1, 0],
  Movie: [4, 3, 1, 0, -1, 1, 2, 3, 3, 2],
  Music: [4, 3, 1, -1, -1, 0, 1, 3, 4, 4],
  Rock: [5, 4, 2, -1, -2, -1, 2, 4, 5, 5],
  Classical: [3, 2, 1, 0, 0, 0, -1, 1, 2, 3],
  Headphones: [3, 5, 2, -1, -1, 1, 3, 5, 6, 6],
  'Small speakers': [-4, -2, 1, 3, 3, 3, 2, 1, 0, -1],
};

class AudioChain {
  constructor(video) {
    const ctx = new AudioContext({ latencyHint: 'playback' });
    this.ctx = ctx;
    this.source = ctx.createMediaElementSource(video);
    this.delay = ctx.createDelay(5);
    this.preamp = ctx.createGain();
    this.bands = EQ_BANDS.map((f, i) => {
      const b = ctx.createBiquadFilter();
      b.type = i === 0 ? 'lowshelf' : i === EQ_BANDS.length - 1 ? 'highshelf' : 'peaking';
      b.frequency.value = f;
      b.Q.value = 1.1;
      return b;
    });
    this.leveler = ctx.createDynamicsCompressor();
    this.leveler.threshold.value = -28;
    this.leveler.knee.value = 24;
    this.leveler.ratio.value = 6;
    this.leveler.attack.value = 0.01;
    this.leveler.release.value = 0.25;
    this.volume = ctx.createGain();
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 512;
    this.analyser.smoothingTimeConstant = 0.82;
    this.levelerOn = false;
    this._connect();
  }

  _connect() {
    const nodes = [this.source, this.delay, this.preamp, ...this.bands, ...(this.levelerOn ? [this.leveler] : []), this.volume, this.analyser, this.ctx.destination];
    nodes.forEach((n) => { try { n.disconnect(); } catch { /* not connected yet */ } });
    nodes.reduce((a, b) => { a.connect(b); return b; });
  }

  resume() { if (this.ctx.state === 'suspended') this.ctx.resume(); }
  setVolume(percent, muted) { this.volume.gain.setTargetAtTime(muted ? 0 : percent / 100, this.ctx.currentTime, 0.015); }
  setBands(values) { values.forEach((db, i) => { this.bands[i].gain.value = db; }); }
  setPreamp(db) { this.preamp.gain.value = 10 ** (db / 20); }
  setDelay(ms) { this.delay.delayTime.value = Math.min(5, Math.max(0, ms / 1000)); }
  setLeveler(on) { if (on !== this.levelerOn) { this.levelerOn = on; this._connect(); } }
  async setOutput(deviceId) { await this.ctx.setSinkId(deviceId === 'default' ? '' : deviceId); }
}

window.AudioChain = AudioChain;
window.EQ_BANDS = EQ_BANDS;
window.EQ_PRESETS = EQ_PRESETS;
