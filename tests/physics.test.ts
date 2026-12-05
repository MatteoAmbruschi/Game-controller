import { describe, expect, it } from 'vitest';
import { estimateCarry, BallSim } from '../game/src/golf/physics.ts';
import { CLUBS, ballSpeedFor } from '../game/src/golf/clubs.ts';
import { Course, S_FAIRWAY } from '../game/src/golf/course.ts';
import { HOLES } from '../game/src/golf/holes.ts';

describe('fisica della palla', () => {
  it('carry del driver plausibile (200-260 m)', () => {
    const d = CLUBS[0];
    const c = estimateCarry(d.maxSpeed, d.launch, d.spin);
    expect(c).toBeGreaterThan(200); expect(c).toBeLessThan(260);
  });

  it('le mazze hanno distanze decrescenti', () => {
    const carries = CLUBS.filter((c) => !c.putter).map((c) => estimateCarry(c.maxSpeed, c.launch, c.spin));
    for (let i = 1; i < carries.length; i++) expect(carries[i]).toBeLessThan(carries[i - 1]);
  });

  it('distanza ~lineare nella potenza', () => {
    const c = CLUBS[3];
    const full = estimateCarry(c.maxSpeed, c.launch, c.spin);
    const half = estimateCarry(ballSpeedFor(c, 0.5), c.launch, c.spin * 0.6);
    expect(half / full).toBeGreaterThan(0.4); expect(half / full).toBeLessThan(0.62);
  });

  it('spin inclinato a sinistra -> curva a sinistra', () => {
    const course = new Course(HOLES[3], 3);
    const b = new BallSim(course);
    b.place(0, 0);
    b.launch({ speed: 60, yaw: 0, launchDeg: 12, backspinRpm: 2600, spinTilt: 0.25 });
    b.runToEnd();
    expect(b.pos.x).toBeLessThan(-5);
  });

  it('putt dritto su green piatto imbucato con la velocità giusta', () => {
    const course = {
      height: () => 0, normal: () => [0, 1, 0], surfaceAt: () => 5, trees: [], wind: { x: 0, z: 0 },
      pin: { x: 0, z: -3 }, waterLevelAt: () => null,
    } as unknown as Course;
    const b = new BallSim(course);
    const px = 0, pz = -3;
    let holed = 0;
    for (const sp of [1.0, 1.3, 1.6, 2.0, 2.5]) {
      b.place(px, pz + 3);
      b.launch({ speed: sp, yaw: 0, launchDeg: 0, backspinRpm: 0, spinTilt: 0 });
      b.runToEnd();
      if (b.state === 'holed') holed++;
    }
    expect(holed).toBeGreaterThanOrEqual(2);
    // troppo forte: esce dalla buca
    b.place(px, pz + 3);
    b.launch({ speed: 4, yaw: 0, launchDeg: 0, backspinRpm: 0, spinTilt: 0 });
    b.runToEnd();
    expect(b.state).not.toBe('holed');
  });

  it('il tee e il green sono superfici giocabili, la linea centrale è fairway', () => {
    for (const [i, h] of HOLES.entries()) {
      const c = new Course(h, i);
      expect(c.surfaceAt(c.pin.x, c.pin.z)).toBe(5);
      if (h.par > 3) expect(c.surfaceAt(c.uc(h.fairwayStart + 60), -(h.fairwayStart + 60))).toBe(S_FAIRWAY);
    }
  });
});
