// Rilevatore di swing "sempre collegato": nessun pulsante da tenere premuto.
//
// Orientamento: filtro AHRS (ahrs.ts, ispirato a x-io Fusion) su giroscopio 400 Hz + accelerometro,
// con reiezione delle accelerazioni, correzione dell'offset e ricostruzione della saturazione.
// L'"asta" è l'asse lungo del telefono: l'angolo θ tra asta e verticale-giù
// è l'angolo della mazza, mostrato SEMPRE dal golfista a schermo.
//
// Flusso automatico:
//   IDLE      telefono non in posizione (non puntato verso terra o in movimento)
//   READY     asta verso terra e ferma ~0,2 s -> riferimento d'address (vibrazione breve)
//   BACKSWING θ supera la soglia
//   DOWNSWING θ diminuisce velocemente dopo un backswing sufficiente
//   IMPATTO   minimo di θ (l'asta ripassa dalla verticale): velocità = velocità angolare dell'asta,
//             faccia e traiettoria misurate rispetto alla linea di tiro (ricavata dal backswing)
//   FOLLOW    follow-through, poi si torna a IDLE/READY
// Tutti i tempi sono quelli del sensore del telefono: il jitter di rete non altera la misura.
import type { Sample } from '../../../shared/protocol.ts';
import { Ahrs } from './ahrs.ts';

/**
 * Affidabilità della faccia: la chiusura della faccia avviene nel tratto più veloce; se resta a lungo
 * al fondo scala non si misura bene (sugli swing reali: ok fino a ~40 ms, spesso sbagliata oltre 80 ms).
 */
export const faceReliability = (satMs: number) => Math.max(0.2, Math.min(1, 1 - (satMs - 40) / 60));

/**
 * Affidabilità dalla variazione della faccia dentro la finestra satura: lì l'istante esatto dell'impatto
 * non si conosce, quindi l'incertezza è metà dell'escursione della faccia in quella finestra.
 * Sugli swing reali: da 2° (faccia ferma, affidabile anche con 60 ms di saturazione) a 80° (inaffidabile).
 */
export const faceReliabilityFromSpread = (spreadRad: number) => {
  const uncDeg = (spreadRad / 2) * (180 / Math.PI);
  return Math.max(0.2, Math.min(1, 1 - (uncDeg - 4) / 20));
};

/** impatto quando, dopo il picco, la velocità scende sotto questa frazione (≈20 ms dopo il picco) */
const BRAKE_RATIO = 0.8;

/** rapporto picco / velocità media del downswing negli swing pieni reali non saturi */
const PEAK_PER_AVG = 1.4;

const addScaled = (a: Vec3, b: Vec3, k: number): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
import {
  type Quat, type Vec3, dot, len, minEigenvector, qConj, qIdentity, qMul, qRotate, qTwistAngle,
} from './quat.ts';

export type SwingPhase = 'idle' | 'ready' | 'backswing' | 'downswing' | 'follow';

export interface SwingProfile {
  /** backswing minimo (rad) perché il ritorno conti come colpo */
  minBackswing: number;
  /** velocità di ritorno dell'asta (rad/s) che fa scattare il downswing */
  downThreshold: number;
  /** velocità all'impatto che vale 100% di potenza (rad/s) */
  fullSpeed: number;
  /** soglia di immobilità (rad/s) */
  stillThreshold: number;
  /** quanto stare fermi per essere "pronti" (ms) */
  stillMs: number;
  /** scostamento massimo dalla posizione d'impugnatura naturale per essere "pronti" (rad) */
  readyTilt: number;
  /**
   * faccia letta all'istante del picco di velocità (swing pieno: l'impatto è lì, il rilevamento arriva
   * ~20–40 ms dopo, quando il polso ha già ruotato) invece che al rilevamento (putt: impatto in basso)
   */
  faceAtPeak: boolean;
}

// fullSpeed tarati sugli swing reali (Mi Note 10 Lite, 33 colpi): swing pieno deciso ≈ 22 rad/s di picco,
// putt lungo ≈ 8 rad/s. Si ritarano con npm run replay sulle registrazioni in recordings/.
export const FULL_SWING: SwingProfile = { minBackswing: 0.7, downThreshold: 4, fullSpeed: 22, stillThreshold: 0.6, stillMs: 200, readyTilt: 0.6, faceAtPeak: true };
export const PUTT_SWING: SwingProfile = { minBackswing: 0.07, downThreshold: 0.35, fullSpeed: 8, stillThreshold: 0.15, stillMs: 250, readyTilt: 0.6, faceAtPeak: false };

export interface SwingResult {
  speed: number;
  power: number;
  /** direzione della faccia all'impatto rispetto alla linea di tiro (rad), + = verso sinistra */
  faceAngle: number;
  /** traiettoria della testa all'impatto rispetto alla linea di tiro (rad), + = verso sinistra (da fuori a dentro) */
  pathAngle: number;
  /** rapporto backswing/downswing (i professionisti stanno attorno a 3) */
  tempo: number;
  /** velocità media del downswing: angolo percorso / durata (rad/s), non risente della saturazione */
  avgSpeed: number;
  /** tempo passato al fondo scala durante il downswing (ms): oltre ~40 ms la faccia è meno affidabile */
  saturatedMs: number;
  /** affidabilità della faccia 0..1 (1 = nessuna saturazione rilevante) */
  faceReliability: number;
  backswing: number;
  backswingMs: number;
  downswingMs: number;
  saturated: boolean;
  t: number;
}

export interface SwingEvents {
  ready?: () => void;
  unready?: () => void;
  backswing?: () => void;
  downswing?: () => void;
  impact?: (r: SwingResult) => void;
  cancel?: (reason: string) => void;
}

/**
 * Impugnatura naturale: retro del telefono nel palmo, schermo verso l'alto. In questa posa
 * l'asse lungo NON è verticale ma inclinato di ~30°: quella è la "mazza dritta".
 * Con readyTilt = 0,6 rad si accetta un telefono inclinato da 0° a ~65° dalla verticale.
 */
export const GRIP_TILT = (30 * Math.PI) / 180;
/** oltre 70° dalla verticale il telefono è "piatto in mano", non impugnato come una mazza */
const COS_MAX_TILT = Math.cos((70 * Math.PI) / 180);

export class SwingDetector {
  profile: SwingProfile = FULL_SWING;
  /** se false segue il movimento (golfista a schermo) ma non genera colpi */
  armed = false;
  events: SwingEvents = {};
  /** filtro d'orientamento */
  readonly ahrs = new Ahrs();
  get gyroMaxRange() { return this.ahrs.gyroRange; }
  set gyroMaxRange(v: number) { this.ahrs.gyroRange = v; }

  phase: SwingPhase = 'idle';
  /** angolo della mazza: + = backswing, - = follow-through (rad) */
  displayAngle = 0;
  /** rotazione della faccia rispetto all'address (rad) */
  displayTwist = 0;
  /** velocità angolare dell'asta (rad/s) */
  liveSpeed = 0;
  /** backswing massimo dello swing in corso (rad) */
  maxBack = 0;
  /** il telefono ha l'asse lungo verticale (impugnato come una mazza) */
  pointingDown = false;
  /** avanzamento verso "pronto" 0..1 */
  readyProgress = 0;

  private lastT = -1;
  private q: Quat = qIdentity();
  private prevQ: Quat = qIdentity();
  private qAddr: Quat = qIdentity();
  private sDev: Vec3 = [0, -1, 0]; // asta in coordinate del telefono (verso terra)
  private theta = 0;
  private thetaRate = 0;
  private stillSince = -1;
  private slowSince = -1;
  private tBack = 0;
  private tDown = 0;
  private tFollow = 0;
  private prevTheta = 0;
  private peakSpeed = 0;
  private peakTwist = 0;
  /** orientamento al picco di velocità (non saturo) */
  private peakQ: Quat = qIdentity();
  /** escursione della faccia nella finestra satura (rad), calcolata da impactFace */
  private faceSpread = 0;
  /** orientamenti del downswing, per leggere la faccia al centro della finestra satura */
  private downHist: { t: number; q: Quat; sat: boolean }[] = [];
  private satMs = 0;
  private downMaxAbs: Vec3 = [0, 0, 0];
  private saturated = false;
  /** asse di rotazione (mondo, integrato) del backswing e della parte non satura del downswing */
  private backAxis: Vec3 = [0, 0, 0];
  private downAxis: Vec3 = [0, 0, 0];
  /** asse del backswing nel frame del telefono (integrato) */
  private backAxisDev: Vec3 = [0, 0, 0];
  /** Σ ω ωᵀ dt (frame telefono, solo campioni non saturi): il suo autovettore minimo è l'asta vera */
  private wCov: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  private w: Vec3 = [0, 0, 0];
  private prevW: Vec3 = [0, 0, 0];
  /** impatto avvenuto in saturazione: si attende la stima del picco (max 60 ms) */
  private pending: { r: SwingResult; tDown: number; until: number } | null = null;

  /**
   * velocità per il 100%. Oltre il fondo scala la velocità è stimata (vedi flushPending), quindi il 100%
   * può stare sopra il fondo scala, ma non troppo (con sensori molto limitati la stima è debole).
   */
  get fullSpeed(): number { return Math.min(this.profile.fullSpeed, this.ahrs.effectiveRange * 1.6); }

  setProfile(p: SwingProfile) {
    this.profile = p;
    if (this.phase !== 'follow') this.toIdle(false);
  }

  arm(on: boolean) {
    this.armed = on;
    if (on && this.phase !== 'follow') this.toIdle(false);
  }

  reset() { this.toIdle(false); }

  private toIdle(notify: boolean) {
    if (this.pending) this.flushPending();
    const was = this.phase;
    this.phase = 'idle';
    this.stillSince = -1;
    this.readyProgress = 0;
    this.maxBack = 0;
    if (notify && was !== 'idle') this.events.unready?.();
  }

  feed(s: Sample) {
    const dt = this.lastT < 0 ? 0 : Math.min(0.05, Math.max(0, (s.t - this.lastT) / 1000));
    this.lastT = s.t;
    const P = this.profile;
    // durante il downswing/follow solo giroscopio: la forza centripeta falserebbe la verticale
    this.ahrs.accelEnabled = this.phase !== 'downswing' && this.phase !== 'follow';
    this.ahrs.update(s, dt);
    if (!this.ahrs.initialised) return;
    this.prevQ = this.q;
    this.q = this.ahrs.q;
    const w = this.ahrs.w;
    this.prevW = this.w;
    this.w = w;
    const wMag = len(w);
    if (this.pending && (!this.ahrs.desatBusy || s.t > this.pending.until)) this.flushPending();

    // "su" del mondo visto dal telefono
    const upDev = this.ahrs.upDevice();
    this.pointingDown = Math.abs(upDev[1]) > COS_MAX_TILT;

    // fuori dallo swing l'asta di riferimento è l'asse lungo rivolto a terra
    // asta "virtuale": l'asse lungo verso terra, ruotato di GRIP_TILT verso il retro del telefono
    // (con lo schermo in alto la verticale cade dietro lo schermo), così a 30° la mazza è dritta
    if (this.phase === 'idle') {
      const ys = upDev[1] > 0 ? -1 : 1, zs = upDev[2] > 0 ? -1 : 1;
      this.sDev = [0, ys * Math.cos(GRIP_TILT), zs * Math.sin(GRIP_TILT)];
    }

    const d = qRotate(this.q, this.sDev); // asta nel mondo
    const theta = Math.acos(Math.max(-1, Math.min(1, -d[2])));
    if (dt > 0) {
      const raw = (theta - this.theta) / dt;
      this.thetaRate += (raw - this.thetaRate) * Math.min(1, dt / 0.006);
    }
    this.prevTheta = this.theta;
    this.theta = theta;
    // velocità = modulo della velocità angolare (l'asse dello swing dipende da come si impugna)
    this.liveSpeed = wMag;
    const wWorld = qRotate(this.q, w);
    const qRel = qMul(qConj(this.qAddr), this.q);
    const twist = qTwistAngle(qRel, this.faceAxis());

    switch (this.phase) {
      case 'idle': {
        this.displayAngle = this.pointingDown ? theta : Math.min(theta, Math.PI / 2);
        this.displayTwist = 0;
        const okPose = this.pointingDown && theta < P.readyTilt && wMag < P.stillThreshold;
        if (!okPose) { this.stillSince = -1; this.readyProgress = 0; break; }
        if (this.stillSince < 0) this.stillSince = s.t;
        this.readyProgress = Math.min(1, (s.t - this.stillSince) / P.stillMs);
        if (s.t - this.stillSince >= P.stillMs) this.enterReady(upDev, s.t);
        break;
      }

      case 'ready': {
        this.displayAngle = theta;
        this.displayTwist = twist;
        if (wMag < P.stillThreshold && theta < P.readyTilt) {
          // fermo all'address: il riferimento segue le piccole correzioni
          this.qAddr = this.q;
          this.sDev = [-upDev[0], -upDev[1], -upDev[2]];
          this.backAxis = [0, 0, 0];
          this.backAxisDev = [0, 0, 0];
          this.wCov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
        }
        if (!this.pointingDown && theta > 1.2) { this.toIdle(true); break; }
        if (theta > Math.max(P.minBackswing * 0.5, 0.05)) {
          this.phase = 'backswing';
          this.tBack = s.t;
          this.maxBack = theta;
          this.slowSince = -1;
          this.events.backswing?.();
        }
        break;
      }

      case 'backswing': {
        this.displayAngle = theta;
        this.displayTwist = twist;
        if (theta > this.maxBack) this.maxBack = theta;
        this.backAxis = addScaled(this.backAxis, wWorld, dt);
        this.backAxisDev = addScaled(this.backAxisDev, w, dt);
        this.accumCov(w, dt);
        if (this.thetaRate < -P.downThreshold && this.maxBack >= P.minBackswing) {
          this.downAxis = [0, 0, 0];
          this.phase = 'downswing';
          this.tDown = s.t;
          this.saturated = false;
          this.peakSpeed = this.liveSpeed;
          this.peakTwist = twist;
          this.peakQ = this.q;
          this.downHist = [];
          this.satMs = 0;
          this.downMaxAbs = [0, 0, 0];
          this.events.downswing?.();
          break;
        }
        if (theta < P.minBackswing * 0.3 && this.thetaRate <= 0 && this.maxBack < P.minBackswing) {
          this.phase = 'ready'; // piccolo movimento: nessun colpo
          break;
        }
        // fermo a lungo fuori dall'address (es. stai guardando lo schermo): non è uno swing
        if (wMag < P.stillThreshold) {
          if (this.slowSince < 0) this.slowSince = s.t;
          if (s.t - this.slowSince > 1500) { this.events.cancel?.('pausa'); this.toIdle(true); }
        } else this.slowSince = -1;
        break;
      }

      case 'downswing': {
        this.displayAngle = theta;
        this.displayTwist = twist;
        if (this.ahrs.saturated) { this.saturated = true; this.satMs += dt * 1000; }
        for (let i = 0; i < 3; i++) this.downMaxAbs[i] = Math.max(this.downMaxAbs[i], Math.abs(this.ahrs.desat[i].busy ? 0 : w[i]));
        const satNow = this.ahrs.saturated || this.ahrs.desatBusy;
        // il piano del downswing si misura solo dove il giroscopio non è saturo
        if (!satNow) this.downAxis = addScaled(this.downAxis, wWorld, dt);
        // l'asta vera invece usa TUTTO il downswing: senza i campioni saturi (proprio la rotazione dello
        // swing, sempre sull'asse z per questo telefono) l'asta stimata si inclinava verso z e la rotazione
        // persa per la saturazione finiva nella faccia (errori di ±90° sugli swing reali)
        this.accumCov(w, dt);
        if (this.downHist.length < 600) this.downHist.push({ t: s.t, q: this.q, sat: satNow });
        if (this.liveSpeed > this.peakSpeed) { this.peakSpeed = this.liveSpeed; this.peakTwist = twist; if (!satNow) this.peakQ = this.q; }
        // impatto, il primo di:
        //  - l'asta ripassa dalla verticale, o θ smette di scendere;
        //  - il telefono FRENA dopo il picco: nei dati reali quasi nessuno arriva alla verticale,
        //    il telefono si ferma prima (nessuno vuole lanciarlo). Il colpo è al picco di velocità.
        const bottomed = theta > this.prevTheta && this.prevTheta < 0.9;
        const throughVertical = theta < 0.04;
        const braking = !this.ahrs.saturated && this.peakSpeed > P.downThreshold * 1.5 && this.liveSpeed < this.peakSpeed * BRAKE_RATIO;
        if (bottomed || throughVertical || braking) {
          const speed = this.peakSpeed;
          // faccia = rotazione attorno all'asta vera rispetto all'address
          const face = this.impactFace(this.peakTwist);
          // putt e swing non saturi: affidabilità piena; swing saturi: dall'escursione della faccia
          const rel = this.profile.faceAtPeak && this.saturated ? faceReliabilityFromSpread(this.faceSpread) : faceReliability(this.satMs);
          const path = this.planePath();
          const downMs = s.t - this.tDown;
          const r: SwingResult = {
            speed, power: speed / this.fullSpeed, faceAngle: face, pathAngle: path, backswing: this.maxBack,
            backswingMs: this.tDown - this.tBack, downswingMs: downMs, tempo: downMs > 0 ? (this.tDown - this.tBack) / downMs : 0,
            avgSpeed: downMs > 0 ? (this.maxBack - Math.max(0, theta)) / (downMs / 1000) : 0,
            saturated: this.saturated, saturatedMs: this.satMs, faceReliability: rel, t: s.t,
          };
          this.phase = 'follow';
          this.tFollow = s.t;
          if (this.saturated) {
            this.pending = { r, tDown: this.tDown, until: s.t + 60 };
            if (!this.ahrs.desatBusy) this.flushPending();
          } else if (this.armed) this.events.impact?.(r);
          break;
        }
        if (s.t - this.tDown > 1200) { this.events.cancel?.('lento'); this.toIdle(true); }
        break;
      }

      case 'follow': {
        // dall'altra parte: angolo negativo per l'animazione del follow-through
        this.displayAngle = -theta;
        this.displayTwist = twist;
        if (s.t - this.tFollow > 700 && wMag < 1.5) this.toIdle(false);
        break;
      }
    }
  }

  /**
   * Impatto in saturazione: il picco vero non si può misurare. Negli swing reali senza saturazione il picco
   * vale ~1,4 volte la velocità MEDIA del downswing (angolo / durata), che non satura mai: si usa quella,
   * mai sotto il fondo scala (minimo certo, visto che il sensore era saturo).
   */
  private flushPending() {
    const p = this.pending!;
    this.pending = null;
    const speed = Math.max(this.ahrs.effectiveRange, PEAK_PER_AVG * p.r.avgSpeed);
    const r: SwingResult = { ...p.r, speed, power: speed / this.fullSpeed };
    if (this.armed) this.events.impact?.(r);
  }

  /**
   * Asse attorno a cui si misura la faccia: l'asta (verso le mani) resa perpendicolare all'asse reale
   * dello swing. Così la rotazione dello swing non viene letta come rotazione della faccia, qualunque
   * sia l'impugnatura (con il telefono a 30° lo swing gira attorno alla normale dello schermo,
   * che non è perpendicolare all'asta).
   */
  private faceAxis(): Vec3 {
    const u: Vec3 = [-this.sDev[0], -this.sDev[1], -this.sDev[2]];
    const n = len(this.backAxisDev);
    if (n < 0.05) return u;
    const a: Vec3 = [this.backAxisDev[0] / n, this.backAxisDev[1] / n, this.backAxisDev[2] / n];
    const k = dot(u, a);
    const v: Vec3 = [u[0] - a[0] * k, u[1] - a[1] * k, u[2] - a[2] * k];
    const m = len(v);
    return m < 0.2 ? u : [v[0] / m, v[1] / m, v[2] / m];
  }

  private accumCov(w: Vec3, dt: number) {
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) this.wCov[i][j] += w[i] * w[j] * dt;
  }

  /**
   * Faccia all'impatto: rotazione attorno all'asta VERA, cioè la direzione perpendicolare a tutte le
   * rotazioni di backswing e downswing (autovettore minimo di Σ ω ωᵀ). Sugli swing reali l'asta vera
   * dista 20–90° da quella ipotizzata dall'impugnatura, che faceva leggere lo swing come rotazione della faccia.
   */
  private impactFace(fallback: number): number {
    const tr = this.wCov[0][0] + this.wCov[1][1] + this.wCov[2][2];
    if (tr < 0.05) return fallback;
    let u = minEigenvector(this.wCov);
    const up: Vec3 = [-this.sDev[0], -this.sDev[1], -this.sDev[2]];
    if (dot(u, up) < 0) u = [-u[0], -u[1], -u[2]];
    const inv = qConj(this.qAddr);
    this.faceSpread = 0;
    if (this.profile.faceAtPeak) {
      let lo = Infinity, hi = -Infinity;
      for (const h of this.downHist) {
        if (!h.sat) continue;
        const f = qTwistAngle(qMul(inv, h.q), u);
        lo = Math.min(lo, f); hi = Math.max(hi, f);
      }
      if (hi >= lo) this.faceSpread = hi - lo;
    }
    return qTwistAngle(qMul(inv, this.impactQ()), u);
  }

  /**
   * Orientamento all'impatto. Swing pieno: al picco di velocità; se il giroscopio era saturo il picco vero
   * non si vede, e si prende il centro della finestra satura (sugli swing reali: dispersione della faccia
   * da ±16° a ±8°). Putt: all'istante del rilevamento (la mazza ripassa dal basso).
   */
  private impactQ(): Quat {
    if (!this.profile.faceAtPeak) return this.q;
    let first = -1, last = -1;
    for (let i = 0; i < this.downHist.length; i++) if (this.downHist[i].sat) { if (first < 0) first = i; last = i; }
    if (first < 0) return this.peakQ;
    const tc = (this.downHist[first].t + this.downHist[last].t) / 2;
    let best = this.downHist[first];
    for (let i = first; i <= last; i++) if (Math.abs(this.downHist[i].t - tc) < Math.abs(best.t - tc)) best = this.downHist[i];
    return best.q;
  }

  /**
   * Traiettoria = rotazione (attorno alla verticale) del piano del downswing rispetto a quello del backswing.
   * + = verso sinistra (da fuori a dentro). Vale per destri e mancini; usa solo dati non saturi.
   */
  private planePath(): number {
    const b = this.backAxis, d = this.downAxis;
    if (Math.hypot(b[0], b[1]) < 0.05 || Math.hypot(d[0], d[1]) < 0.05) return 0;
    let p = Math.atan2(d[1], d[0]) - Math.atan2(-b[1], -b[0]);
    while (p > Math.PI) p -= 2 * Math.PI;
    while (p < -Math.PI) p += 2 * Math.PI;
    return p;
  }

  private enterReady(upDev: Vec3, _t: number) {
    this.backAxis = [0, 0, 0];
    this.backAxisDev = [0, 0, 0];
    this.wCov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    this.phase = 'ready';
    this.qAddr = this.q;
    this.sDev = [-upDev[0], -upDev[1], -upDev[2]];
    this.maxBack = 0;
    this.readyProgress = 1;
    this.events.ready?.();
  }
}
