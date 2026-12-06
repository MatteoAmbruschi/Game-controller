import { describe, expect, it } from 'vitest';
import { Ahrs, AxisDesaturator } from '../game/src/input/ahrs.ts';
import { gravityAccel, qAngle, qConj, qMul, type Quat } from '../game/src/input/quat.ts';
import type { Sample } from '../shared/protocol.ts';

const rx = (deg: number): Quat => { const a = (deg * Math.PI) / 360; return [Math.sin(a), 0, 0, Math.cos(a)]; };
const tiltErr = (a: Quat, b: Quat) => {
  // errore d'inclinazione (ignora l'imbardata): angolo tra i "su" visti dal telefono
  const ua = gravityAccel(a), ub = gravityAccel(b);
  const d = (ua[0] * ub[0] + ua[1] * ub[1] + ua[2] * ub[2]) / (9.81 * 9.81);
  return (Math.acos(Math.min(1, d)) * 180) / Math.PI;
};
function still(q: Quat, t: number, gyro: [number, number, number] = [0, 0, 0], grv: Quat = q): Sample {
  const a = gravityAccel(q);
  return { t, qx: grv[0], qy: grv[1], qz: grv[2], qw: grv[3], gx: gyro[0], gy: gyro[1], gz: gyro[2], ax: a[0], ay: a[1], az: a[2] };
}

describe('AHRS (stile Fusion)', () => {
  it('corregge l\'inclinazione con l\'accelerometro', () => {
    const truth = rx(60);
    const f = new Ahrs();
    // inizializzato con un rotation vector sbagliato di 20°
    f.update(still(truth, 0, [0, 0, 0], rx(40)), 0);
    expect(tiltErr(f.q, truth)).toBeGreaterThan(15);
    for (let i = 1; i <= 400 * 3; i++) f.update(still(truth, i * 2.5, [0, 0, 0], rx(40)), 0.0025);
    expect(tiltErr(f.q, truth)).toBeLessThan(1);
  });

  it('stima e rimuove l\'offset del giroscopio da fermo (niente deriva)', () => {
    const truth = rx(60);
    const f = new Ahrs();
    const bias: [number, number, number] = [0.02, -0.015, 0.03];
    for (let i = 0; i <= 400 * 60; i++) f.update(still(truth, i * 2.5, bias), i ? 0.0025 : 0);
    expect(Math.abs(f.offset[0] - bias[0])).toBeLessThan(0.003);
    expect(Math.abs(f.offset[2] - bias[2])).toBeLessThan(0.003);
  });

  it('ignora l\'accelerometro durante accelerazioni forti (reiezione)', () => {
    const truth = rx(60);
    const f = new Ahrs();
    f.update(still(truth, 0), 0);
    // 1 s di accelerazione laterale di 8 m/s² a telefono fermo: senza reiezione l'inclinazione si sporcherebbe
    for (let i = 1; i <= 400; i++) {
      const s = still(truth, i * 2.5);
      s.ax += 8;
      f.update(s, 0.0025);
    }
    expect(f.accelRejected).toBe(true);
    expect(tiltErr(f.q, truth)).toBeLessThan(0.5);
  });
});

describe('ricostruzione della saturazione', () => {
  it('a fine saturazione stima il picco', () => {
    const d = new AxisDesaturator();
    const lim = 17.45;
    for (let i = 0; i <= 120; i++) {
      const t = i * 0.0025;
      const truth = i <= 40 ? (26 * i) / 40 : Math.max(0, 26 - (26 * (i - 40)) / 40);
      d.feed(t, Math.min(lim, truth), lim);
    }
    // stima prudente: oltre il fondo scala, ma non più del 25% (vedi MAX_OVER, tarato sui dati reali)
    expect(d.peak).toBeGreaterThan(lim * 1.15);
    expect(d.peak).toBeLessThanOrEqual(lim * 1.25 + 1e-9);
  });

  it('estrapola una rampa oltre il fondo scala (fino al limite prudente)', () => {
    const d = new AxisDesaturator();
    const lim = 17.45;
    let maxEst = 0, errAtPeak = 0;
    // rampa 0 -> 26 rad/s in 100 ms, poi giù
    for (let i = 0; i <= 80; i++) {
      const t = i * 0.0025;
      const truth = i <= 40 ? (26 * i) / 40 : 26 - (26 * (i - 40)) / 40;
      const est = d.feed(t, Math.min(lim, truth), lim);
      maxEst = Math.max(maxEst, est);
      if (i === 40) errAtPeak = Math.abs(est - truth);
    }
    expect(maxEst).toBeCloseTo(lim * 1.25, 1);
    expect(errAtPeak).toBeLessThan(26 - lim * 1.25 + 0.5);
  });

  it('senza saturazione non tocca il segnale', () => {
    const d = new AxisDesaturator();
    for (let i = 0; i < 50; i++) expect(d.feed(i * 0.0025, Math.sin(i), 17)).toBe(Math.sin(i));
  });

  it('l\'orientamento integrato resta giusto anche oltre il fondo scala', () => {
    const f = new Ahrs();
    f.gyroRange = 17.45;
    let truth = rx(60);
    f.update(still(truth, 0), 0);
    const dt = 0.0025;
    // rotazione di ~2,3 rad attorno a x con picco 26 rad/s
    for (let i = 1; i <= 80; i++) {
      const w = i <= 40 ? (26 * i) / 40 : 26 - (26 * (i - 40)) / 40;
      truth = qMul(truth, rx((w * dt * 180) / Math.PI));
      const s = still(truth, i * 2.5, [Math.min(17.45, w), 0, 0]);
      f.update(s, dt);
    }
    // la stima finale arriva ~15 ms dopo la fine della saturazione
    for (let i = 81; i <= 100; i++) f.update(still(truth, i * 2.5), dt);
    const errDeg = (qAngle(qMul(qConj(truth), f.q)) * 180) / Math.PI;
    expect(Math.min(errDeg, 360 - errDeg)).toBeLessThan(8);
  });
});
