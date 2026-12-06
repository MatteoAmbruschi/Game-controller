// Audio del gioco con WebAudio: musica e ambiente in loop (con dissolvenza), jingle, voci dell'annunciatore,
// folla e suoni d'interfaccia da file liberi (game/public/audio, vedi CREDITS.md), più effetti procedurali
// (colpo, rimbalzi, alberi) che dipendono dalla forza del colpo. Se un file manca o non si decodifica
// si usa il suono procedurale equivalente.

const FILES = {
  musicMenu: 'music-menu.ogg',
  musicCourse: 'music-course.ogg',
  birds: 'amb-birds.ogg',
  jingleGreat: 'jingle-great.ogg',
  jingleGood: 'jingle-good.ogg',
  jingleBad: 'jingle-bad.ogg',
  jingleFail: 'jingle-fail.ogg',
  jingleTurn: 'jingle-turn.ogg',
  jingleHole: 'jingle-hole.ogg',
  uiMove: 'ui-move.ogg',
  uiStart: 'ui-start.ogg',
  uiClub: 'ui-club.ogg',
  uiReady: 'ui-ready.ogg',
  uiToggle: 'ui-toggle.ogg',
  crowdSoft: 'crowd-soft.mp3',
  crowdStrong: 'crowd-strong.mp3',
  splash: 'splash.ogg',
  cup: 'cup.ogg',
  vAlbatross: 'voice/albatross.wav',
  vEagle: 'voice/eagle.wav',
  vBirdie: 'voice/birdie.wav',
  vPar: 'voice/par.wav',
  vBogey: 'voice/bogey.wav',
  vDoubleBogey: 'voice/doublebogey.wav',
  vTripleBogey: 'voice/triplebogey.wav',
  vHoleInOne: 'voice/holeinone.wav',
  vOutOfBounds: 'voice/outofbounds.wav',
  vGiveUp: 'voice/giveuphole.wav',
  vHole: 'voice/holenumber.wav',
  v1: 'voice/1.wav', v2: 'voice/2.wav', v3: 'voice/3.wav', v4: 'voice/4.wav', v5: 'voice/5.wav',
  v6: 'voice/6.wav', v7: 'voice/7.wav', v8: 'voice/8.wav', v9: 'voice/9.wav',
} as const;
type SoundName = keyof typeof FILES;
type Track = 'menu' | 'course';
type Bus = 'sfx' | 'voice' | 'music' | 'amb';

/** volumi di base dei canali */
const MUSIC_VOL = 0.3;
const AMB_VOL = 0.35;
const VOICE_VOL = 1.0;
const DUCK = 0.35;
const MUSIC_KEY = 'swing.music';

interface PlayOpts { gain?: number; delay?: number; offset?: number; dur?: number; fade?: number; bus?: Bus; rate?: number }
interface Loop { name: SoundName; src: AudioBufferSourceNode; gain: GainNode }

export class Sfx {
  ctx: AudioContext | null = null;
  musicOn = localStorage.getItem(MUSIC_KEY) !== '0';
  private noise: AudioBuffer | null = null;
  private master: GainNode | null = null;
  private buses = {} as Record<Bus, GainNode>;
  private bufs = new Map<SoundName, AudioBuffer>();
  private data = new Map<SoundName, Promise<ArrayBuffer | null>>();
  private wantTrack: Track | null = null;
  private wantAmb = false;
  private music: Loop | null = null;
  private amb: Loop | null = null;
  private duckUntil = 0;

  private base: string;

  constructor(base = 'audio/') {
    this.base = base;
    // i file si scaricano subito; la decodifica richiede l'AudioContext (dopo un gesto dell'utente)
    if (typeof fetch === 'function') {
      for (const [k, f] of Object.entries(FILES) as [SoundName, string][]) {
        this.data.set(k, fetch(this.base + f).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null));
      }
    }
  }

  /** Va chiamato dopo un gesto dell'utente sulla pagina (politica autoplay dei browser). */
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const c = this.ctx = new AC({ latencyHint: 'interactive' });
      this.master = c.createGain();
      this.master.gain.value = 0.8;
      this.master.connect(c.destination);
      const vols: Record<Bus, number> = { sfx: 1, voice: VOICE_VOL, music: this.musicOn ? MUSIC_VOL : 0, amb: this.musicOn ? AMB_VOL : 0 };
      for (const b of Object.keys(vols) as Bus[]) {
        const g = c.createGain(); g.gain.value = vols[b]; g.connect(this.master); this.buses[b] = g;
      }
      const len = c.sampleRate * 2;
      this.noise = c.createBuffer(1, len, c.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      c.addEventListener('statechange', () => this.applyLoops());
      for (const [k, p] of this.data) {
        void p.then(async (ab) => {
          if (!ab) return;
          try {
            // decodeAudioData consuma il buffer: se ne passa una copia
            this.bufs.set(k, await c.decodeAudioData(ab.slice(0)));
            if (k === 'musicMenu' || k === 'musicCourse' || k === 'birds') this.applyLoops();
          } catch { /* formato non supportato: resta il procedurale */ }
        });
      }
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
  }

  get ready() { return this.ctx?.state === 'running'; }

  // ================================================================ file
  /** suona un file; false se non è (ancora) disponibile */
  play(name: SoundName, o: PlayOpts = {}): boolean {
    const b = this.bufs.get(name);
    if (!this.ready || !b) return false;
    const c = this.ctx!, t = c.currentTime + (o.delay ?? 0);
    const src = c.createBufferSource(); src.buffer = b;
    src.playbackRate.value = o.rate ?? 1;
    const g = c.createGain();
    const gain = o.gain ?? 1;
    g.gain.setValueAtTime(gain, t);
    const off = Math.min(o.offset ?? 0, Math.max(0, b.duration - 0.1));
    if (o.dur !== undefined) {
      const fade = o.fade ?? 0.4;
      const end = t + o.dur;
      g.gain.setValueAtTime(gain, Math.max(t, end - fade));
      g.gain.linearRampToValueAtTime(0.0001, end);
      src.start(t, off); src.stop(end + 0.05);
    } else src.start(t, off);
    src.connect(g).connect(this.buses[o.bus ?? 'sfx']);
    return true;
  }

  /** abbassa la musica per far sentire voce e jingle */
  private duck(secs: number) {
    if (!this.ready || !this.musicOn) return;
    const c = this.ctx!, t = c.currentTime, g = this.buses.music.gain;
    this.duckUntil = Math.max(this.duckUntil, t + secs);
    g.cancelScheduledValues(t);
    g.setTargetAtTime(MUSIC_VOL * DUCK, t, 0.08);
    g.setTargetAtTime(MUSIC_VOL, this.duckUntil, 0.6);
  }

  // ================================================================ musica e ambiente
  /** brano di sottofondo (con dissolvenza incrociata); null = silenzio */
  setMusic(track: Track | null) { this.wantTrack = track; this.applyLoops(); }
  /** cinguettii in loop sul percorso */
  setAmbience(on: boolean) { this.wantAmb = on; this.applyLoops(); }

  toggleMusic(): boolean {
    this.musicOn = !this.musicOn;
    localStorage.setItem(MUSIC_KEY, this.musicOn ? '1' : '0');
    if (this.ctx) {
      const t = this.ctx.currentTime;
      for (const [b, v] of [['music', MUSIC_VOL], ['amb', AMB_VOL]] as const) {
        const g = this.buses[b].gain;
        g.cancelScheduledValues(t);
        g.setTargetAtTime(this.musicOn ? v : 0, t, 0.15);
      }
    }
    this.play('uiToggle', { gain: 0.6 });
    return this.musicOn;
  }

  private applyLoops() {
    if (!this.ready) return;
    const want: SoundName | null = this.wantTrack === 'menu' ? 'musicMenu' : this.wantTrack === 'course' ? 'musicCourse' : null;
    this.music = this.swapLoop(this.music, want, 'music', 2.5);
    this.amb = this.swapLoop(this.amb, this.wantAmb ? 'birds' : null, 'amb', 3);
  }

  private swapLoop(cur: Loop | null, want: SoundName | null, bus: Bus, fadeIn: number): Loop | null {
    if (cur?.name === want) return cur;
    if (want && !this.bufs.get(want)) return cur; // non ancora decodificato: si riprova a caricamento finito
    const c = this.ctx!, t = c.currentTime;
    if (cur) {
      cur.gain.gain.cancelScheduledValues(t);
      cur.gain.gain.setValueAtTime(cur.gain.gain.value, t);
      cur.gain.gain.linearRampToValueAtTime(0.0001, t + 1.5);
      cur.src.stop(t + 1.6);
    }
    if (!want) return null;
    const src = c.createBufferSource();
    src.buffer = this.bufs.get(want)!;
    src.loop = true;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(1, t + fadeIn);
    src.connect(g).connect(this.buses[bus]);
    src.start(t);
    return { name: want, src, gain: g };
  }

  // ================================================================ procedurali
  private noiseBurst(dur: number, freq: number, q: number, gain: number, type: BiquadFilterType = 'bandpass', delay = 0) {
    const c = this.ctx!; const t = c.currentTime + delay;
    const src = c.createBufferSource(); src.buffer = this.noise;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.buses.sfx);
    src.start(t, Math.random()); src.stop(t + dur + 0.05);
  }

  private tone(freq: number, dur: number, gain: number, type: OscillatorType = 'sine', delay = 0, slide = 0) {
    const c = this.ctx!; const t = c.currentTime + delay;
    const o = c.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.buses.sfx);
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
  tree() { if (this.ready) for (let i = 0; i < 5; i++) this.noiseBurst(0.08, 1800 + i * 300, 2, 0.15, 'bandpass', i * 0.04); }
  private procCup() { for (let i = 0; i < 4; i++) this.tone(1800 - i * 200, 0.05, 0.3 / (i + 1), 'square', i * 0.07); }
  private procApplause(intensity: number) {
    for (let i = 0; i < 40 * intensity; i++) this.noiseBurst(0.04, 1500 + Math.random() * 2500, 3, 0.12, 'bandpass', Math.random() * 2.2);
  }
  private procFanfare(delay = 0) { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.25, 0.2, 'triangle', delay + i * 0.12)); }

  // ================================================================ eventi di gioco
  uiMove(up = true) { if (this.ready && !this.play('uiMove', { gain: 0.7, rate: up ? 1.12 : 1 })) this.tone(up ? 880 : 660, 0.06, 0.15); }
  uiClub(up = true) { if (this.ready && !this.play('uiClub', { gain: 0.6, rate: up ? 1.1 : 0.95 })) this.tone(up ? 880 : 660, 0.06, 0.15); }
  uiStart() { if (this.ready && !this.play('uiStart', { gain: 0.8 })) this.procFanfare(); }
  /** il telefono è fermo: si può tirare */
  readyTick() { if (this.ready) this.play('uiReady', { gain: 0.35 }); }
  /** cambio di giocatore */
  turn() { if (this.ready && this.play('jingleTurn', { gain: 0.55 })) this.duck(1.2); }

  /** inizio buca: jingle + "Hole number N" */
  holeIntro(n: number) {
    if (!this.ready) return;
    this.play('jingleHole', { gain: 0.5 });
    const digit = `v${n}` as SoundName;
    if (n >= 1 && n <= 9 && this.bufs.has('vHole') && this.bufs.has(digit)) {
      const d0 = this.bufs.get('vHole')!.duration;
      this.play('vHole', { bus: 'voice', delay: 1.2 });
      this.play(digit, { bus: 'voice', delay: 1.2 + d0 * 0.92 });
    }
    this.duck(3.2);
  }

  /** palla in buca: rumore della buca, voce del risultato, jingle e folla in base al punteggio */
  holed(strokes: number, diff: number) {
    if (!this.ready) return;
    if (!this.play('cup', { gain: 0.9 })) this.procCup();
    const voice: SoundName | undefined = strokes === 1 ? 'vHoleInOne'
      : ({ '-3': 'vAlbatross', '-2': 'vEagle', '-1': 'vBirdie', '0': 'vPar', '1': 'vBogey', '2': 'vDoubleBogey', '3': 'vTripleBogey' } as Record<string, SoundName>)[String(diff)];
    const great = strokes === 1 || diff < 0;
    if (voice) this.play(voice, { bus: 'voice', delay: 0.45 });
    const jingle: SoundName = great ? 'jingleGreat' : diff === 0 ? 'jingleGood' : 'jingleBad';
    if (!this.play(jingle, { gain: 0.7, delay: 1.3 }) && great) this.procFanfare(1.3);
    if (great) { if (!this.play('crowdStrong', { gain: 0.55, delay: 0.3, dur: 6, fade: 2 })) this.procApplause(1.5); }
    else if (diff === 0) { if (!this.play('crowdSoft', { gain: 0.4, offset: 2 + Math.random() * 12, delay: 0.3, dur: 4, fade: 1.5 })) this.procApplause(1); }
    else if (!this.bufs.has('crowdSoft')) this.procApplause(0.4);
    this.duck(3.5);
  }

  /** bel colpo (in green da lontano, vicino alla bandiera): applauso breve */
  niceShot(strong = false) {
    if (!this.ready) return;
    if (!this.play(strong ? 'crowdStrong' : 'crowdSoft', { gain: strong ? 0.4 : 0.35, offset: strong ? 0 : 2 + Math.random() * 12, dur: strong ? 4 : 3, fade: 1.5 })) this.procApplause(strong ? 1 : 0.6);
  }

  splash() {
    if (!this.ready) return;
    if (!this.play('splash', { gain: 0.9 })) {
      this.noiseBurst(0.6, 500, 0.4, 0.5, 'lowpass');
      this.noiseBurst(0.3, 2000, 0.6, 0.2, 'bandpass', 0.05);
    }
    this.play('jingleFail', { gain: 0.6, delay: 0.7 });
    this.duck(2);
  }

  outOfBounds() {
    if (!this.ready) return;
    this.play('vOutOfBounds', { bus: 'voice' });
    this.play('jingleFail', { gain: 0.6, delay: 1.1 });
    this.duck(2.4);
  }

  /** palla raccolta (troppi colpi) */
  pickedUp() { if (this.ready && this.play('vGiveUp', { bus: 'voice', delay: 0.8 })) this.duck(2.5); }

  /** fine partita */
  finale() {
    if (!this.ready) return;
    if (!this.play('jingleGreat', { gain: 0.8 })) this.procFanfare();
    if (!this.play('crowdStrong', { gain: 0.5, delay: 0.4, dur: 8, fade: 3 })) this.procApplause(1.5);
    this.duck(4);
  }
}
