import { describe, expect, it } from 'vitest';
import { SwingDetector, type SwingResult, PUTT_SWING } from '../game/src/input/swing.ts';
import { synthSwing, type SynthOpts } from '../game/src/input/synth.ts';

function run(opts: SynthOpts, det = new SwingDetector()) {
  const { samples, impactT } = synthSwing(opts);
  const out: SwingResult[] = [];
  let ready = 0;
  det.events = { impact: (r) => out.push(r), ready: () => ready++ };
  det.arm(true);
  for (const s of samples) det.feed(s);
  return { out, impactT, ready, det };
}

describe('SwingDetector (sempre collegato, senza pulsanti)', () => {
  it('diventa pronto da fermo e rileva un singolo impatto, al momento giusto', () => {
    const { out, impactT, ready } = run({ peak: 18 });
    expect(ready).toBeGreaterThanOrEqual(1);
    expect(out).toHaveLength(1);
    expect(out[0].speed).toBeGreaterThan(16.5);
    expect(out[0].speed).toBeLessThan(19.5);
    expect(Math.abs(out[0].t - impactT)).toBeLessThan(6);
    expect(out[0].backswing).toBeGreaterThan(2.0);
  });

  it('la potenza cresce in modo monotono con la velocità', () => {
    const speeds = [6, 10, 14, 18, 24].map((p) => run({ peak: p }).out[0].speed);
    for (let i = 1; i < speeds.length; i++) expect(speeds[i]).toBeGreaterThan(speeds[i - 1]);
  });

  it('il segno della faccia segue la rotazione del polso', () => {
    const left = run({ peak: 16, twistDeg: 8 }).out[0].faceAngle;
    const right = run({ peak: 16, twistDeg: -8 }).out[0].faceAngle;
    const square = run({ peak: 16, twistDeg: 0 }).out[0].faceAngle;
    expect(left).toBeGreaterThan(0.08);
    expect(right).toBeLessThan(-0.08);
    expect(Math.abs(square)).toBeLessThan(0.03);
  });

  it('telefono tenuto piatto (non come una mazza): nessun colpo', () => {
    expect(run({ peak: 18, flat: true }).out).toHaveLength(0);
  });

  it('senza fermarsi prima (non pronto): nessun colpo', () => {
    expect(run({ peak: 18, still: 0.05 }).out).toHaveLength(0);
  });

  it('backswing troppo piccolo: nessun colpo', () => {
    expect(run({ peak: 10, backswing: 0.3 }).out).toHaveLength(0);
  });

  it('disarmato: segue il movimento ma non tira', () => {
    const { samples } = synthSwing({ peak: 18 });
    const det = new SwingDetector();
    let n = 0, maxAngle = 0;
    det.events = { impact: () => n++ };
    det.arm(false);
    for (const s of samples) { det.feed(s); maxAngle = Math.max(maxAngle, det.displayAngle); }
    expect(n).toBe(0);
    expect(maxAngle).toBeGreaterThan(2);
  });

  it('il golfista segue il telefono: angolo mostrato = angolo reale', () => {
    const { samples } = synthSwing({ peak: 18, backswing: 1.5 });
    const det = new SwingDetector();
    det.arm(true);
    let maxA = 0;
    for (const s of samples) { det.feed(s); maxA = Math.max(maxA, det.displayAngle); }
    expect(maxA).toBeGreaterThan(1.4);
    expect(maxA).toBeLessThan(1.6);
  });

  it('putt: swing piccolo e lento', () => {
    const det = new SwingDetector();
    det.setProfile(PUTT_SWING);
    const { out } = run({ peak: 2, backswing: 0.3 }, det);
    expect(out).toHaveLength(1);
    expect(out[0].power).toBeGreaterThan(0.4);
    expect(out[0].power).toBeLessThan(0.6);
  });

  it('robusto a 200 Hz', () => {
    const { out } = run({ peak: 18, hz: 200 });
    expect(out).toHaveLength(1);
    expect(out[0].speed).toBeGreaterThan(16);
  });
});

describe('fondo scala del giroscopio', () => {
  it('la potenza piena si adegua al sensore (Mi Note 10 Lite: 17,4 rad/s)', () => {
    const det = new SwingDetector();
    det.gyroMaxRange = 17.45;
    expect(det.fullSpeed).toBeCloseTo(14.83, 1);
    const { out } = run({ peak: 14.8 }, det);
    expect(out[0].power).toBeGreaterThan(0.93);
  });
});

describe('impugnatura (retro nel palmo, schermo in alto)', () => {
  for (const grip of [0, 15, 30, 45, 60]) {
    it(`telefono inclinato di ${grip}° dalla verticale: pronto e colpo valido`, () => {
      const { out, ready } = run({ peak: 16, gripDeg: grip });
      expect(ready).toBeGreaterThanOrEqual(1);
      expect(out).toHaveLength(1);
      expect(out[0].speed).toBeGreaterThan(14.5);
    });
  }

  it('a 30° la mazza a schermo è dritta (angolo ~0)', () => {
    const { samples } = synthSwing({ peak: 16, gripDeg: 30 });
    const det = new SwingDetector();
    det.arm(true);
    for (const s of samples.slice(0, 150)) det.feed(s);
    expect(det.phase).toBe('ready');
    expect(Math.abs(det.displayAngle)).toBeLessThan(0.05);
  });

  it('quasi orizzontale (80°): non è un\'impugnatura da mazza, nessun colpo', () => {
    expect(run({ peak: 16, gripDeg: 80 }).out).toHaveLength(0);
  });
});
