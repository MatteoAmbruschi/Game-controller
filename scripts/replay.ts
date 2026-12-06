// Ripassa le registrazioni di swing reali nel rilevatore attuale e confronta i risultati.
// Uso:  npm run replay                 (tutte le registrazioni in recordings/)
//       npm run replay -- file.json    (solo quelle indicate)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FULL_SWING, PUTT_SWING, SwingDetector, type SwingResult } from '../game/src/input/swing.ts';
import { type Recording, unpackSample } from '../shared/recording.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, 'recordings');
const putt = process.argv.includes('--putt');
let files = process.argv.slice(2).filter((a) => !a.startsWith('--'));
if (!files.length) files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(dir, f)) : [];
if (!files.length) { console.log('Nessuna registrazione: apri /debug.html e fai qualche swing col telefono.'); process.exit(0); }

const deg = 180 / Math.PI;
const fmt = (r: SwingResult) =>
  `ω ${r.speed.toFixed(1)} · media ${(r.avgSpeed ?? r.backswing / (r.downswingMs / 1000)).toFixed(1)} rad/s · ${(r.power * 100).toFixed(0)}% · ` +
  `faccia ${(r.faceAngle * deg).toFixed(1)}° · traiett. ${((r.pathAngle ?? 0) * deg).toFixed(1)}° · ` +
  `back ${(r.backswing * deg).toFixed(0)}° ${r.backswingMs.toFixed(0)}/${r.downswingMs.toFixed(0)} ms${r.saturated ? ` · SATURO ${(r.saturatedMs ?? 0).toFixed(0)} ms, affid. faccia ${((r.faceReliability ?? 1) * 100).toFixed(0)}%` : ""}`;
const summary: string[] = [];

for (const f of files) {
  const rec = JSON.parse(fs.readFileSync(path.isAbsolute(f) ? f : path.resolve(f), 'utf8')) as Recording;
  const det = new SwingDetector();
  det.gyroMaxRange = rec.device.gyroMaxRange;
  const isPutt = putt || /impatto-p\.json$/.test(f);
  det.setProfile(isPutt ? PUTT_SWING : FULL_SWING);
  det.arm(true);
  const events: string[] = [];
  let satSamples = 0, maxW = 0;
  det.events = {
    ready: () => events.push('pronto'),
    cancel: (why) => events.push(`annullato(${why})`),
    impact: (r) => events.push(`IMPATTO ${fmt(r)}`),
  };
  for (const a of rec.samples) {
    const s = unpackSample(a);
    const w = Math.max(Math.abs(s.gx), Math.abs(s.gy), Math.abs(s.gz));
    maxW = Math.max(maxW, w);
    if (w >= rec.device.gyroMaxRange * 0.985) satSamples++;
    det.feed(s);
  }
  const dur = rec.samples.length ? (rec.samples[rec.samples.length - 1][0] - rec.samples[0][0]) / 1000 : 0;
  console.log(`\n${path.basename(f)}  [${rec.label}]  ${rec.samples.length} campioni, ${dur.toFixed(1)} s, |ω| max ${maxW.toFixed(1)} rad/s, saturi ${satSamples}`);
  if (rec.result && (rec.result as SwingResult).speed !== undefined) console.log(`  gioco:  ${fmt(rec.result as SwingResult)}`);
  console.log(`  ora:    ${events.join('  →  ') || '(niente)'}${det.ahrs.clipLevel ? `   [fondo scala reale ${det.ahrs.clipLevel.toFixed(2)}]` : ''}`);
  const imp = events.filter((e) => e.startsWith('IMPATTO')).length;
  summary.push(`${isPutt ? 'putt' : 'pieno'}:${imp}`);
}
const count = (k: string) => summary.filter((x) => x.startsWith(k)).length;
const hits = (k: string) => summary.filter((x) => x.startsWith(k) && !x.endsWith(':0')).length;
console.log(`
Colpi rilevati: pieni ${hits('pieno')}/${count('pieno')}, putt ${hits('putt')}/${count('putt')}`);
