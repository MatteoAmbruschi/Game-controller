// Stima d'orientamento del telefono (AHRS) a partire da giroscopio + accelerometro.
//
// Ispirato all'algoritmo di x-io Technologies "Fusion" (MIT, github.com/xioTechnologies/Fusion):
//  - correzione dell'inclinazione con l'accelerometro (filtro complementare tipo Mahony, guadagno 0,5);
//  - REIEZIONE DELL'ACCELERAZIONE: se l'accelerometro non punta dove ci si aspetta la gravità
//    (es. forza centripeta durante lo swing) la correzione viene sospesa e si usa solo il giroscopio;
//    se la reiezione dura troppo a telefono quasi fermo scatta il "recupero";
//  - CORREZIONE DELL'OFFSET del giroscopio: nei momenti di immobilità l'offset residuo viene
//    stimato con un passa-basso a frequenza molto bassa (niente deriva quando il telefono è appoggiato).
// In più: RICOSTRUZIONE DELLA SATURAZIONE. Il giroscopio del Mi Note 10 Lite satura a ~17,4 rad/s,
// meno della velocità di uno swing deciso. Quando un asse è al fondo scala il valore viene stimato
// estrapolando il tratto precedente (idea dei brevetti sui sensori per mazze: regressione sui punti
// prima del clipping), così angolo integrato, istante d'impatto e velocità restano plausibili.
// Il GAME_ROTATION_VECTOR di Android serve solo per l'inizializzazione (o se manca l'accelerometro):
// è filtrato e in ritardo durante i movimenti veloci.
import type { Sample } from '../../../shared/protocol.ts';
import {
  type Quat, type Vec3, cross, dot, len, qConj, qFromTo, qIdentity, qIntegrateBody, qNormalize, qRotate,
} from './quat.ts';

const G = 9.81;

export interface AhrsSettings {
  /** guadagno della correzione con l'accelerometro (rad/s per rad di errore) */
  gain: number;
  /** errore massimo (gradi) tra accelerometro e gravità stimata oltre il quale l'accelerometro è ignorato */
  accelRejectionDeg: number;
  /** scostamento massimo del modulo dell'accelerazione da g (frazione) */
  accelMagTolerance: number;
  /** secondi di reiezione continua (a telefono lento) prima del recupero forzato */
  recoveryS: number;
  /** soglia di immobilità per la stima dell'offset (rad/s, Fusion: 3 °/s) */
  offsetThreshold: number;
  /** quanto stare immobili prima di aggiornare l'offset (s) */
  offsetStillS: number;
  /** frequenza di taglio del passa-basso dell'offset (Hz) */
  offsetCutoffHz: number;
}

export const DEFAULT_AHRS: AhrsSettings = {
  gain: 0.5, accelRejectionDeg: 10, accelMagTolerance: 0.2, recoveryS: 1.0,
  offsetThreshold: (3 * Math.PI) / 180, offsetStillS: 1.0, offsetCutoffHz: 0.05,
};

/**
 * Ricostruisce un asse del giroscopio durante la saturazione.
 * In tempo reale: estrapola il tratto prima del clipping (lineare, o parabola se sta già frenando).
 * A posteriori (≈15 ms dopo la fine): modello a due rette (pendenza d'ingresso e d'uscita) smussato,
 * da cui il picco stimato e la correzione dell'angolo integrato in eccesso/difetto.
 */
export class AxisDesaturator {
  private ht: number[] = [];
  private hv: number[] = [];
  private clipping = false;
  private lastT = 0;
  private t0 = 0;
  private a = 0; private b = 0; private c = 0;
  private bLin = 0;
  private sign = 1;
  private L = 0;
  private tStart = 0;
  private tEnd = 0;
  private sumEst = 0;
  private post: [number, number][] | null = null;
  /** episodio concluso: picco stimato (con segno) e istanti */
  peak = 0;
  peakFrom = 0;
  peakTo = 0;
  /** correzione d'angolo (rad) da applicare all'orientamento, poi azzerata da chi la usa */
  correction = 0;
  /** finestra di storia usata per l'estrapolazione (s) */
  static WINDOW = 0.03;
  /** stima massima rispetto al fondo scala */
  static MAX_OVER = 1.25;

  reset() { this.ht = []; this.hv = []; this.clipping = false; this.post = null; this.correction = 0; this.peak = 0; }

  /** saturazione in corso o in attesa della stima finale */
  get busy() { return this.clipping || this.post !== null; }

  /** t in secondi, v misurato, lim = fondo scala; clipped = il campione è al fondo scala. */
  feed(t: number, v: number, lim: number, clipped = Math.abs(v) >= lim): number {
    const dt = this.lastT ? Math.max(0, t - this.lastT) : 0;
    this.lastT = t;
    if (!clipped) {
      if (this.clipping) { this.clipping = false; this.tEnd = t; this.post = []; }
      if (this.post) {
        this.post.push([t, v]);
        if (this.post.length >= 6 || t - this.tEnd > 0.016) this.finalize();
      }
      this.ht.push(t); this.hv.push(v);
      while (this.ht.length > 2 && t - this.ht[0] > AxisDesaturator.WINDOW) { this.ht.shift(); this.hv.shift(); }
      return v;
    }
    if (!this.clipping) {
      if (this.post) this.finalize();
      this.clipping = true;
      this.sign = Math.sign(v);
      this.L = Math.abs(v);
      this.tStart = this.ht.length ? this.ht[this.ht.length - 1] : t;
      this.sumEst = 0;
      this.fit(t, v);
    }
    const x = t - this.t0;
    const est = this.a + this.b * x + this.c * x * x;
    const s = this.sign;
    // il vero valore è almeno il fondo scala e non molto oltre: negli swing reali registrati
    // (Mi Note 10 Lite) l'orientamento finale dice che il picco supera di poco il fondo scala
    const out = s * Math.min(lim * AxisDesaturator.MAX_OVER, Math.max(Math.abs(v), s * est));
    this.sumEst += (out - v) * dt;
    return out;
  }

  private finalize() {
    const post = this.post ?? [];
    this.post = null;
    const s = this.sign, T = Math.max(0, this.tEnd - this.tStart);
    let b1 = s * this.bLin;
    let b2 = 0;
    if (post.length >= 2) {
      const [ta, va] = post[0], [tb, vb] = post[post.length - 1];
      if (tb > ta) b2 = (s * (vb - va)) / (tb - ta);
    }
    if (b1 <= 10 && b2 < -10) b1 = -b2;
    if (b2 >= -10) b2 = -Math.max(10, b1);
    b1 = Math.max(10, b1);
    // due rette che si incontrano (triangolo), smussate verso una parabola
    const hTri = T / (1 / b1 + 1 / -b2);
    const h = Math.min(this.L * (AxisDesaturator.MAX_OVER - 1), hTri * 0.75);
    const area = h * T * 0.58;
    this.peak = s * (this.L + h);
    this.peakFrom = this.tStart; this.peakTo = this.tEnd;
    this.correction += s * area - this.sumEst;
  }

  /** regressione (lineare o quadratica) sui campioni prima della saturazione */
  private fit(t: number, v: number) {
    const n = this.ht.length;
    this.t0 = n ? this.ht[n - 1] : t;
    this.a = n ? this.hv[n - 1] : v; this.b = 0; this.c = 0; this.bLin = 0;
    if (n < 3) return;
    // minimi quadrati quadratici su x = t - t0
    let S0 = 0, S1 = 0, S2 = 0, S3 = 0, S4 = 0, T0 = 0, T1 = 0, T2 = 0;
    for (let i = 0; i < n; i++) {
      const x = this.ht[i] - this.t0, y = this.hv[i], x2 = x * x;
      S0++; S1 += x; S2 += x2; S3 += x2 * x; S4 += x2 * x2; T0 += y; T1 += x * y; T2 += x2 * y;
    }
    const det3 = (m: number[]) => m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
    const D = det3([S0, S1, S2, S1, S2, S3, S2, S3, S4]);
    // lineare: sempre disponibile
    const dl = S0 * S2 - S1 * S1;
    let a = T0 / S0, b = 0, c = 0;
    if (Math.abs(dl) > 1e-12) { b = (S0 * T1 - S1 * T0) / dl; a = (T0 - b * S1) / S0; }
    this.bLin = b;
    if (n >= 5 && Math.abs(D) > 1e-18) {
      const qa = det3([T0, S1, S2, T1, S2, S3, T2, S3, S4]) / D;
      const qb = det3([S0, T0, S2, S1, T1, S3, S2, T2, S4]) / D;
      const qc = det3([S0, S1, T0, S1, S2, T1, S2, S3, T2]) / D;
      // la parabola solo se "frena" verso un picco (curvatura opposta alla pendenza): previsione prudente
      if (qc * qb < 0) { a = qa; b = qb; c = qc; }
    }
    this.a = a; this.b = b; this.c = c;
  }
}

export class Ahrs {
  settings: AhrsSettings;
  /** orientamento dispositivo -> mondo (z verso l'alto) */
  q: Quat = qIdentity();
  initialised = false;
  /** offset residuo stimato del giroscopio (rad/s, frame dispositivo) */
  offset: Vec3 = [0, 0, 0];
  /** velocità angolare corretta (offset + saturazione) dell'ultimo campione */
  w: Vec3 = [0, 0, 0];
  /** almeno un asse al fondo scala nell'ultimo campione */
  saturated = false;
  /** l'accelerometro è stato ignorato nell'ultimo campione */
  accelRejected = false;
  /** se false: solo giroscopio (es. durante il downswing) */
  accelEnabled = true;
  /** fondo scala dichiarato dal telefono (rad/s) */
  gyroRange = 34.9;
  /**
   * fondo scala REALE appreso dai dati: il valore a cui il segnale resta incollato.
   * Il Mi Note 10 Lite dichiara 17,45 rad/s ma satura a 20,02. 0 = non ancora visto.
   */
  clipLevel = 0;
  private prevAbs: Vec3 = [0, 0, 0];
  private flat = [0, 0, 0];

  readonly desat = [new AxisDesaturator(), new AxisDesaturator(), new AxisDesaturator()];
  private stillT = 0;
  /** tempo dall'inizializzazione: guadagno alto all'inizio (come Fusion) */
  private age = 0;
  private rejectT = 0;

  constructor(settings: Partial<AhrsSettings> = {}) { this.settings = { ...DEFAULT_AHRS, ...settings }; }

  /** gravità stimata ("su") vista dal telefono, unitaria */
  upDevice(): Vec3 { return qRotate(qConj(this.q), [0, 0, 1]); }

  /** fondo scala effettivo (rad/s) */
  get effectiveRange() { return Math.max(this.gyroRange, this.clipLevel); }

  /** una saturazione è in corso o in attesa della stima finale */
  get desatBusy() { return this.desat.some((d) => d.busy); }

  reset() {
    this.initialised = false; this.stillT = 0; this.rejectT = 0; this.age = 0;
    for (const d of this.desat) d.reset();
  }

  update(s: Sample, dt: number) {
    const S = this.settings;
    const acc: Vec3 = [s.ax, s.ay, s.az];
    const aMag = len(acc);
    const accOk = Number.isFinite(aMag) && aMag > 2;
    let grv: Quat | null = [s.qx, s.qy, s.qz, s.qw];
    if (!grv.every(Number.isFinite) || Math.hypot(...grv) < 0.5) grv = null;

    if (!this.initialised) {
      // inizializzazione: rotation vector di Android, altrimenti inclinazione dall'accelerometro
      if (grv) this.q = qNormalize(grv);
      else if (accOk) this.q = qFromTo([acc[0] / aMag, acc[1] / aMag, acc[2] / aMag], [0, 0, 1]);
      else return;
      this.initialised = true;
    }

    // 1) saturazione  2) offset
    // un asse è saturo quando il valore resta incollato (identico) vicino al fondo scala:
    // tre campioni uguali insegnano il livello reale, che da lì in poi basta da solo
    const tS = s.t / 1000;
    const raw: Vec3 = [s.gx, s.gy, s.gz];
    this.saturated = false;
    for (let i = 0; i < 3; i++) {
      const av = Math.abs(raw[i]);
      const flatNow = av > 0.8 * this.gyroRange && Math.abs(av - this.prevAbs[i]) < 2e-3;
      this.flat[i] = flatNow ? this.flat[i] + 1 : 0;
      if (this.flat[i] >= 2 && av > this.clipLevel) this.clipLevel = av;
      this.prevAbs[i] = av;
      const clipped = this.clipLevel ? av >= this.clipLevel - 0.02 : flatNow;
      if (clipped) this.saturated = true;
      raw[i] = this.desat[i].feed(tS, raw[i], this.clipLevel || av, clipped);
    }
    const w: Vec3 = [raw[0] - this.offset[0], raw[1] - this.offset[1], raw[2] - this.offset[2]];
    if (Math.abs(w[0]) < S.offsetThreshold && Math.abs(w[1]) < S.offsetThreshold && Math.abs(w[2]) < S.offsetThreshold) {
      this.stillT += dt;
      if (this.stillT > S.offsetStillS) {
        const k = Math.min(1, 2 * Math.PI * S.offsetCutoffHz * dt);
        for (let i = 0; i < 3; i++) { this.offset[i] += w[i] * k; w[i] -= w[i] * k; }
      }
    } else this.stillT = 0;
    this.w = w;
    if (dt <= 0) return;
    this.age += dt;
    // correzione a posteriori della saturazione: ruota della differenza d'angolo stimata (frame corpo)
    const corr: Vec3 = [this.desat[0].correction, this.desat[1].correction, this.desat[2].correction];
    if (corr[0] || corr[1] || corr[2]) {
      for (const d of this.desat) d.correction = 0;
      this.q = qIntegrateBody(this.q, corr, 1);
    }

    // 3) correzione dell'inclinazione con l'accelerometro (con reiezione)
    let fb: Vec3 = [0, 0, 0];
    // rampa iniziale: da 10 al guadagno normale in 1,5 s, senza reiezione
    const init = this.age < 1.5;
    let gain = init ? S.gain + (10 - S.gain) * (1 - this.age / 1.5) : S.gain;
    this.accelRejected = false;
    if (accOk && this.accelEnabled) {
      const am: Vec3 = [acc[0] / aMag, acc[1] / aMag, acc[2] / aMag];
      const v = this.upDevice();
      const e = cross(am, v);
      const errDeg = (Math.atan2(len(e), dot(am, v)) * 180) / Math.PI;
      // la rampa finisce appena la stima ha agganciato la gravità
      if (init && errDeg < 1) this.age = 1.5;
      const bad = !init && errDeg > S.accelRejectionDeg || Math.abs(aMag - G) > S.accelMagTolerance * G;
      if (!bad) { fb = e; this.rejectT = 0; }
      else {
        this.accelRejected = true;
        // recupero: rifiutato a lungo mentre il telefono è lento -> la stima è sbagliata, non l'accelerometro
        if (len(w) < 1.5 && Math.abs(aMag - G) < S.accelMagTolerance * G) {
          this.rejectT += dt;
          if (this.rejectT > S.recoveryS) { fb = e; gain = S.gain * 4; this.accelRejected = false; }
        } else this.rejectT = 0;
      }
    } else if (!accOk && grv && len(w) < 3) {
      // niente accelerometro (sorgenti sintetiche vecchie): ci si appoggia al rotation vector
      let g = qNormalize(grv);
      if (dot([this.q[0], this.q[1], this.q[2]], [g[0], g[1], g[2]]) + this.q[3] * g[3] < 0) g = [-g[0], -g[1], -g[2], -g[3]];
      const al = len(w) < 1 ? 0.03 : 0.006;
      this.q = qNormalize([
        this.q[0] + (g[0] - this.q[0]) * al, this.q[1] + (g[1] - this.q[1]) * al,
        this.q[2] + (g[2] - this.q[2]) * al, this.q[3] + (g[3] - this.q[3]) * al,
      ]);
    }

    // 4) integrazione
    this.q = qIntegrateBody(this.q, [w[0] + gain * fb[0], w[1] + gain * fb[1], w[2] + gain * fb[2]], dt);
  }
}
