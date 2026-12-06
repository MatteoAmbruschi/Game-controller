// Generatore di swing sintetici coerenti (giroscopio + quaternione integrato).
// Telefono impugnato come una mazza: asse lungo (y) verticale; swing attorno a x, faccia attorno a y.
import type { Sample } from '../../../shared/protocol.ts';
import { type Quat, type Vec3, gravityAccel, qConj, qIntegrateBody, qRotate } from './quat.ts';

export interface SynthOpts {
  peak: number;
  backswing?: number;
  twistDeg?: number;
  hz?: number;
  noise?: number;
  /** telefono tenuto piatto in mano (asse lungo orizzontale) */
  flat?: boolean;
  /** pausa iniziale da fermi (s) */
  still?: number;
  /** inclinazione dell'impugnatura dalla verticale (gradi), schermo verso l'alto; default 30 */
  gripDeg?: number;
  /** fondo scala del giroscopio (rad/s): oltre viene tagliato come su un telefono vero */
  clip?: number;
  /** rotazione del piano del downswing (gradi), + = traiettoria verso sinistra (da fuori a dentro) */
  pathDeg?: number;
  /** aggiunge la forza centripeta all'accelerometro (raggio m), default 0,6 */
  radius?: number;
  /**
   * forma "reale" (dalle registrazioni): velocità a campana nel downswing, picco a metà discesa,
   * il telefono frena e si ferma prima della verticale (a `stopRad` dall'address). impactT = picco.
   */
  brake?: boolean;
  stopRad?: number;
}

export function synthSwing(o: SynthOpts): { samples: Sample[]; impactT: number } {
  const hz = o.hz ?? 400, dt = 1 / hz;
  const thMax = o.backswing ?? 2.2;
  const twist = ((o.twistDeg ?? 0) * Math.PI) / 180;
  const noise = o.noise ?? 0.02;
  const samples: Sample[] = [];
  // Rx(90° - grip): asse lungo inclinato di "grip" dalla verticale, schermo verso l'alto
  const a0 = ((90 - (o.gripDeg ?? 30)) * Math.PI) / 180;
  let q: Quat = o.flat ? [0, 0, 0, 1] : [Math.sin(a0 / 2), 0, 0, Math.cos(a0 / 2)];
  let t = 0;
  let rnd = 12345;
  const rn = () => { rnd = (rnd * 1103515245 + 12345) & 0x7fffffff; return (rnd / 0x7fffffff - 0.5) * 2 * noise; };
  const clip = o.clip ?? Infinity;
  const r = o.radius ?? 0.6;
  const g = ((90 - (o.gripDeg ?? 30)) * Math.PI) / 180;
  // verso le mani (su per l'asta) nel frame del telefono: opposto all'asta virtuale
  const toHands: Vec3 = [0, Math.sin(g), Math.cos(g)];
  const cl = (v: number) => Math.max(-clip, Math.min(clip, v));
  const push = (gx: number, gy: number, gz = 0) => {
    q = qIntegrateBody(q, [gx, gy, gz], dt);
    const a = gravityAccel(q);
    const c = (gx * gx + gz * gz) * r; // centripeta verso il centro di rotazione
    samples.push({
      t: t * 1000, qx: q[0], qy: q[1], qz: q[2], qw: q[3], gx: cl(gx + rn()), gy: cl(gy + rn()), gz: cl(gz + rn()),
      ax: a[0] + toHands[0] * c, ay: a[1] + toHands[1] * c, az: a[2] + toHands[2] * c,
    });
    t += dt;
  };
  // downswing su un piano ruotato attorno alla verticale del mondo
  const p = ((o.pathDeg ?? 0) * Math.PI) / 180;
  const axisWorld: Vec3 = [Math.cos(p), Math.sin(p), 0];
  const pushDown = (rate: number, gy: number) => {
    const wd = qRotate(qConj(q), [axisWorld[0] * rate, axisWorld[1] * rate, axisWorld[2] * rate]);
    push(wd[0], wd[1] + gy, wd[2]);
  };
  for (let i = 0; i < (o.still ?? 0.5) * hz; i++) push(0, 0);
  const tb = 0.8, wb = thMax / tb;
  for (let i = 0; i < tb * hz; i++) push(wb * Math.sin((Math.PI * i) / (tb * hz)) * (Math.PI / 2), 0);
  for (let i = 0; i < 0.08 * hz; i++) push(0, 0);
  if (o.brake) {
    // mezza sinusoide: angolo percorso = 2·picco·T/π
    const travel = thMax - (o.stopRad ?? 0.35);
    const Tb = (Math.PI * travel) / (2 * o.peak);
    const nb = Math.round(Tb * hz);
    const impactB = (t + Tb / 2) * 1000;
    const nTwB = Math.max(1, Math.round(nb * 0.3));
    for (let i = 0; i < nb; i++) {
      const tw = i >= nb / 2 - nTwB && i < nb / 2 ? twist / (nTwB * dt) : 0;
      pushDown(-o.peak * Math.sin((Math.PI * (i + 0.5)) / nb), tw);
    }
    for (let i = 0; i < 0.8 * hz; i++) push(0, 0);
    return { samples, impactT: impactB };
  }
  const T = (2 * thMax) / o.peak;
  const n = Math.round(T * hz);
  const impactT = (t + T) * 1000;
  // la faccia ruota nell'ultimo 30% del downswing, come in uno swing reale
  const nTw = Math.max(1, Math.round(n * 0.3));
  for (let i = 0; i < n; i++) pushDown(-o.peak * ((i + 0.5) / n), i >= n - nTw ? twist / (nTw * dt) : 0);
  for (let i = 0; i < 0.4 * hz; i++) pushDown(-o.peak * Math.max(0, 1 - i / (0.3 * hz)), 0);
  for (let i = 0; i < 0.6 * hz; i++) push(0, 0);
  return { samples, impactT };
}
