// Effetti sonori procedurali con WebAudio (nessun file audio).
export class Sfx {
  ctx: AudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private master: GainNode | null = null;

  /** Va chiamato dopo un gesto dell'utente sulla pagina (politica autoplay dei browser). */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.8;
      this.master.connect(this.ctx.destination);
      const len = this.ctx.sampleRate * 2;
      this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  get ready() { return this.ctx?.state === 'running'; }

  private noiseBurst(dur: number, freq: number, q: number, gain: number, type: BiquadFilterType = 'bandpass', delay = 0) {
    const c = this.ctx!; const t = c.currentTime + delay;
    const src = c.createBufferSource(); src.buffer = this.noise;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master!);
    src.start(t, Math.random()); src.stop(t + dur + 0.05);
  }

  private tone(freq: number, dur: number, gain: number, type: OscillatorType = 'sine', delay = 0, slide = 0) {
    const c = this.ctx!; const t = c.currentTime + delay;
    const o = c.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master!);
    o.start(t); o.stop(t + dur + 0.05);
  }

  hit(power: number) {
    if (!this.ready) return;
    this.noiseBurst(0.09, 2500 + power * 1500, 0.8, 0.9 * Math.min(1, 0.4 + power));
    this.tone(1400 + power * 600, 0.07, 0.35, 'triangle', 0, 0.6);
    this.noiseBurst(0.35, 900, 0.5, 0.12, 'highpass', 0.02); // fruscio d'aria
  }
  putt(power: number) {
    if (!this.ready) return;
    this.tone(900, 0.06, 0.25 + power * 0.25, 'triangle', 0, 0.8);
    this.noiseBurst(0.04, 3000, 1, 0.2);
  }
  bounce(v: number, sand: boolean) {
    if (!this.ready || v < 1) return;
    this.noiseBurst(sand ? 0.12 : 0.05, sand ? 600 : 1200, 0.7, Math.min(0.5, v / 30));
  }
  cup() {
    if (!this.ready) return;
    for (let i = 0; i < 4; i++) this.tone(1800 - i * 200, 0.05, 0.3 / (i + 1), 'square', i * 0.07);
  }
  splash() {
    if (!this.ready) return;
    this.noiseBurst(0.6, 500, 0.4, 0.5, 'lowpass');
    this.noiseBurst(0.3, 2000, 0.6, 0.2, 'bandpass', 0.05);
  }
  tree() { if (this.ready) for (let i = 0; i < 5; i++) this.noiseBurst(0.08, 1800 + i * 300, 2, 0.15, 'bandpass', i * 0.04); }
  applause(intensity = 1) {
    if (!this.ready) return;
    for (let i = 0; i < 40 * intensity; i++) this.noiseBurst(0.04, 1500 + Math.random() * 2500, 3, 0.12, 'bandpass', Math.random() * 2.2);
  }
  blip(up = true) { if (this.ready) this.tone(up ? 880 : 660, 0.06, 0.15, 'sine'); }
  fanfare() {
    if (!this.ready) return;
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.25, 0.2, 'triangle', i * 0.12));
  }
}
