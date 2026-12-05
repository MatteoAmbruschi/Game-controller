// Generatore di swing sintetici coerenti (giroscopio + quaternione integrato).
// Telefono impugnato come una mazza: asse lungo (y) verticale; swing attorno a x, faccia attorno a y.
import type { Sample } from '../../../shared/protocol.ts';
import { type Quat, qIntegrateBody } from './quat.ts';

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
}

export function synthSwing(o: SynthOpts): { samples: Sample[]; impactT: number } {
  const hz = o.hz ?? 400, dt = 1 / hz;
  const thMax = o.backswing ?? 2.2;
  const twist = ((o.twistDeg ?? 0) * Math.PI) / 180;
  const noise = o.noise ?? 0.02;
  const samples: Sample[] = [];
  // Rx(90° - grip): asse lungo inclinato di "grip" dalla verticale, schermo verso l'alto
  const a = ((90 - (o.gripDeg ?? 30)) * Math.PI) / 180;
  let q: Quat = o.flat ? [0, 0, 0, 1] : [Math.sin(a / 2), 0, 0, Math.cos(a / 2)];
  let t = 0;
  let rnd = 12345;
  const rn = () => { rnd = (rnd * 1103515245 + 12345) & 0x7fffffff; return (rnd / 0x7fffffff - 0.5) * 2 * noise; };
  const push = (gx: number, gy: number) => {
    q = qIntegrateBody(q, [gx, gy, 0], dt);
    samples.push({ t: t * 1000, qx: q[0], qy: q[1], qz: q[2], qw: q[3], gx: gx + rn(), gy: gy + rn(), gz: rn(), ax: 0, ay: 9.81, az: 0 });
    t += dt;
  };
  for (let i = 0; i < (o.still ?? 0.5) * hz; i++) push(0, 0);
  const tb = 0.8, wb = thMax / tb;
  for (let i = 0; i < tb * hz; i++) push(wb * Math.sin((Math.PI * i) / (tb * hz)) * (Math.PI / 2), 0);
  for (let i = 0; i < 0.08 * hz; i++) push(0, 0);
  const T = (2 * thMax) / o.peak;
  const n = Math.round(T * hz);
  const impactT = (t + T) * 1000;
  // la faccia ruota nell'ultimo 30% del downswing, come in uno swing reale
  const nTw = Math.max(1, Math.round(n * 0.3));
  for (let i = 0; i < n; i++) push(-o.peak * ((i + 0.5) / n), i >= n - nTw ? twist / (nTw * dt) : 0);
  for (let i = 0; i < 0.4 * hz; i++) push(-o.peak * Math.max(0, 1 - i / (0.3 * hz)), 0);
  for (let i = 0; i < 0.6 * hz; i++) push(0, 0);
  return { samples, impactT };
}
