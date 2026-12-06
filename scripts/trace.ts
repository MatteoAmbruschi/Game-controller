// Traccia campione per campione di una registrazione: fase, angolo della mazza, velocità.
// Uso: node scripts/trace.ts recordings/<file>.json [--putt] [--every=4]
import fs from 'node:fs';
import { FULL_SWING, PUTT_SWING, SwingDetector } from '../game/src/input/swing.ts';
import { unpackSample, type Recording } from '../shared/recording.ts';
const f = process.argv[2];
const rec = JSON.parse(fs.readFileSync(f, 'utf8')) as Recording;
const every = Number(process.argv.find((a) => a.startsWith('--every='))?.slice(8) ?? 4);
const det = new SwingDetector();
det.gyroMaxRange = rec.device.gyroMaxRange;
det.setProfile(process.argv.includes('--putt') || /impatto-p\.json$/.test(f) ? PUTT_SWING : FULL_SWING);
det.arm(true);
let mark = '';
det.events = { ready: () => (mark = 'PRONTO'), backswing: () => (mark = 'BACK'), downswing: () => (mark = 'DOWN'), impact: (r) => (mark = `IMPATTO ${r.speed.toFixed(1)}`), cancel: (w) => (mark = `annullato ${w}`) };
const t0 = rec.samples[0][0];
rec.samples.forEach((a, i) => {
  const s = unpackSample(a);
  det.feed(s);
  if (det.phase === 'idle' && !mark) return;
  if (i % every === 0 || mark) {
    console.log(`${(s.t - t0).toFixed(0).padStart(5)}  ${det.phase.padEnd(9)} θ=${(det.displayAngle * 57.3).toFixed(0).padStart(5)}°  ω=${det.liveSpeed.toFixed(1).padStart(5)}  |g|=${Math.hypot(s.gx, s.gy, s.gz).toFixed(1).padStart(5)}  ${mark}`);
    mark = '';
  }
});
