// Rilevatore di swing "sempre collegato": nessun pulsante da tenere premuto.
//
// Orientamento: integrazione del giroscopio (400 Hz) corretta lentamente verso il
// GAME_ROTATION_VECTOR quando il telefono è quasi fermo (filtro complementare).
// L'"asta" è l'asse lungo del telefono: l'angolo θ tra asta e verticale-giù
// è l'angolo della mazza, mostrato SEMPRE dal golfista a schermo.
//
// Flusso automatico:
//   IDLE      telefono non in posizione (non puntato verso terra o in movimento)
//   READY     asta verso terra e ferma ~0,2 s -> riferimento d'address (vibrazione breve)
//   BACKSWING θ supera la soglia
//   DOWNSWING θ diminuisce velocemente dopo un backswing sufficiente
//   IMPATTO   minimo di θ (l'asta ripassa dalla verticale): velocità = velocità angolare dell'asta
//   FOLLOW    follow-through, poi si torna a IDLE/READY
// Tutti i tempi sono quelli del sensore del telefono: il jitter di rete non altera la misura.
import type { Sample } from '../../../shared/protocol.ts';
import {
  type Quat, type Vec3, cross, len, qConj, qIdentity, qIntegrateBody, qMul, qNormalize, qRotate, qTwistAngle,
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
}

export const FULL_SWING: SwingProfile = { minBackswing: 0.7, downThreshold: 4, fullSpeed: 20, stillThreshold: 0.6, stillMs: 200, readyTilt: 0.6 };
export const PUTT_SWING: SwingProfile = { minBackswing: 0.07, downThreshold: 0.35, fullSpeed: 4, stillThreshold: 0.15, stillMs: 250, readyTilt: 0.6 };

export interface SwingResult {
  speed: number;
  power: number;
  /** rotazione della faccia attorno all'asta all'impatto (rad), + = faccia verso sinistra */
  faceAngle: number;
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
  gyroMaxRange = 34.9;
  events: SwingEvents = {};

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
  private hasQ = false;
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
  private prevSpeed = 0;
  private prevTwist = 0;
  private saturated = false;

  /** velocità per il 100%: non oltre l'85% del fondo scala del giroscopio (es. Mi Note 10 Lite: 17,4 rad/s) */
  get fullSpeed(): number { return Math.min(this.profile.fullSpeed, this.gyroMaxRange * 0.85); }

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
    const was = this.phase;
    this.phase = 'idle';
    this.stillSince = -1;
    this.readyProgress = 0;
    this.maxBack = 0;
    if (notify && was !== 'idle') this.events.unready?.();
  }

  /** Orientamento stimato (dispositivo -> mondo, z verso l'alto). */
  private updateOrientation(s: Sample, w: Vec3, wMag: number, dt: number) {
    let g: Quat = [s.qx, s.qy, s.qz, s.qw];
    if (!Number.isFinite(g[3]) || Math.hypot(g[0], g[1], g[2], g[3]) < 0.5) g = this.hasQ ? this.q : qIdentity();
    g = qNormalize(g);
    if (!this.hasQ) { this.q = g; this.hasQ = true; return; }
    this.q = qIntegrateBody(this.q, w, dt);
    // correzione verso il rotation vector solo a bassa velocità (in volo il giroscopio è più affidabile)
    // durante uno swing solo giroscopio: il rotation vector è in ritardo e altererebbe l'angolo
    const swinging = this.phase === 'backswing' || this.phase === 'downswing' || this.phase === 'follow';
    const alpha = swinging ? 0 : wMag < 1 ? 0.03 : wMag < 3 ? 0.006 : 0;
    if (alpha > 0) {
      if (this.q[0] * g[0] + this.q[1] * g[1] + this.q[2] * g[2] + this.q[3] * g[3] < 0) g = [-g[0], -g[1], -g[2], -g[3]];
      this.q = qNormalize([
        this.q[0] + (g[0] - this.q[0]) * alpha, this.q[1] + (g[1] - this.q[1]) * alpha,
        this.q[2] + (g[2] - this.q[2]) * alpha, this.q[3] + (g[3] - this.q[3]) * alpha,
      ]);
    }
  }

  feed(s: Sample) {
    const dt = this.lastT < 0 ? 0 : Math.min(0.05, Math.max(0, (s.t - this.lastT) / 1000));
    this.lastT = s.t;
    const w: Vec3 = [s.gx, s.gy, s.gz];
    const wMag = len(w);
    const P = this.profile;
    this.updateOrientation(s, w, wMag, dt);

    // "su" del mondo visto dal telefono
    const upDev = qRotate(qConj(this.q), [0, 0, 1]);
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
    this.liveSpeed = len(cross(w, this.sDev));
    const qRel = qMul(qConj(this.qAddr), this.q);
    const twist = qTwistAngle(qRel, [-this.sDev[0], -this.sDev[1], -this.sDev[2]]);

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
        if (this.thetaRate < -P.downThreshold && this.maxBack >= P.minBackswing) {
          this.phase = 'downswing';
          this.tDown = s.t;
          this.saturated = false;
          this.prevSpeed = this.liveSpeed;
          this.prevTwist = twist;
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
        const lim = this.gyroMaxRange * 0.98;
        if (Math.abs(s.gx) >= lim || Math.abs(s.gy) >= lim || Math.abs(s.gz) >= lim) this.saturated = true;
        // impatto: il minimo di θ (l'asta smette di scendere e riparte dall'altra parte)
        const bottomed = theta > this.prevTheta && this.prevTheta < 0.9;
        const throughVertical = theta < 0.04;
        if (bottomed || throughVertical) {
          const useCur = throughVertical && !bottomed;
          const speed = Math.max(this.prevSpeed, useCur ? this.liveSpeed : this.prevSpeed);
          const face = useCur ? twist : this.prevTwist;
          const r: SwingResult = {
            speed, power: this.saturated ? Math.max(1, speed / this.fullSpeed) : speed / this.fullSpeed, faceAngle: face, backswing: this.maxBack,
            backswingMs: this.tDown - this.tBack, downswingMs: s.t - this.tDown, saturated: this.saturated,
            t: useCur ? s.t : s.t - dt * 1000,
          };
          this.phase = 'follow';
          this.tFollow = s.t;
          if (this.armed) this.events.impact?.(r);
          break;
        }
        if (s.t - this.tDown > 1200) { this.events.cancel?.('lento'); this.toIdle(true); }
        this.prevSpeed = this.liveSpeed;
        this.prevTwist = twist;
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

  private enterReady(upDev: Vec3, _t: number) {
    this.phase = 'ready';
    this.qAddr = this.q;
    this.sDev = [-upDev[0], -upDev[1], -upDev[2]];
    this.maxBack = 0;
    this.readyProgress = 1;
    this.events.ready?.();
  }
}
