// Regressione su swing REALI registrati col telefono (Mi Note 10 Lite, 2026-12-06).
// Se si cambia il rilevatore questi test dicono se i colpi veri restano riconosciuti e sensati.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FULL_SWING, PUTT_SWING, SwingDetector, type SwingResult } from '../game/src/input/swing.ts';
import { type Recording, unpackSample } from '../shared/recording.ts';

const DIR = path.join(__dirname, 'fixtures', 'swings');

function replay(name: string) {
  const rec = JSON.parse(fs.readFileSync(path.join(DIR, `${name}.json`), 'utf8')) as Recording;
  const det = new SwingDetector();
  det.gyroMaxRange = rec.device.gyroMaxRange;
  det.setProfile(name.endsWith('-p') ? PUTT_SWING : FULL_SWING);
  det.arm(true);
  const out: SwingResult[] = [];
  det.events = { impact: (r) => out.push(r) };
  for (const a of rec.samples) det.feed(unpackSample(a));
  return { out, det };
}

// [nome, potenza minima, massima]: intervalli larghi attorno alla taratura attuale
const SHOTS: [string, number, number][] = [
  ['13-52-24-impatto-p', 0.1, 0.35],
  ['13-52-06-impatto-p', 0.6, 0.95],
  ['13-53-30-impatto-p', 0.75, 1.15],
  ['13-52-51-impatto-sw', 0.4, 0.7],
  ['13-51-59-impatto-sw', 0.6, 0.95],
  ['13-51-39-impatto-d', 0.8, 1.15],
  ['13-54-28-impatto-3w', 0.85, 1.2],
  ['13-55-24-impatto-d', 0.8, 1.15],
];

describe('swing reali registrati', () => {
  for (const [name, lo, hi] of SHOTS) {
    it(`${name}: un solo colpo, potenza ${Math.round(lo * 100)}–${Math.round(hi * 100)}%, faccia sensata`, () => {
      const { out } = replay(name);
      expect(out).toHaveLength(1);
      const r = out[0];
      expect(r.power).toBeGreaterThan(lo);
      expect(r.power).toBeLessThan(hi);
      if (r.faceReliability >= 0.5) expect(Math.abs(r.faceAngle)).toBeLessThan((25 * Math.PI) / 180);
    });
  }

  it('putt: più forte = più potenza', () => {
    const p = ['13-52-24-impatto-p', '13-52-06-impatto-p', '13-53-30-impatto-p'].map((n) => replay(n).out[0].power);
    expect(p[1]).toBeGreaterThan(p[0]);
    expect(p[2]).toBeGreaterThan(p[1]);
  });

  it('impara il fondo scala reale (20,02 rad/s, il telefono ne dichiara 17,45)', () => {
    const { det } = replay('13-51-39-impatto-d');
    expect(det.ahrs.clipLevel).toBeGreaterThan(19.9);
    expect(det.ahrs.clipLevel).toBeLessThan(20.1);
  });

  // swing saturi (giroscopio al fondo scala per 60–75 ms): con l'asta stimata su tutto il downswing e la
  // faccia letta al centro della finestra satura, i valori restano piccoli; prima uscivano 30–100°
  it('swing saturo, faccia stabile: misurata e affidabile', () => {
    for (const n of ['16-31-12-impatto-d', '16-05-52-impatto-d']) {
      const r = replay(n).out[0];
      expect(r.saturatedMs).toBeGreaterThan(55);
      expect(Math.abs(r.faceAngle)).toBeLessThan((10 * Math.PI) / 180);
      expect(r.faceReliability).toBeGreaterThan(0.85);
    }
  });

  it('swing saturo, faccia che gira veloce nella finestra satura: poco affidabile', () => {
    const r = replay('13-55-35-impatto-5i').out[0];
    expect(r.faceReliability).toBeLessThan(0.4);
  });

  it('movimento annullato: nessun colpo', () => {
    expect(replay('13-56-17-annullato').out).toHaveLength(0);
  });
});
