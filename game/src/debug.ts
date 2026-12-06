import { ControllerHub, type Pad } from './net/controller.ts';
import { VirtualPad } from './net/virtual-pad.ts';
import { SwingDetector } from './input/swing.ts';
import type { Sample } from '../../shared/protocol.ts';
import { packSample, type Recording } from '../../shared/recording.ts';

const hub = new ControllerHub();
hub.connect();
new VirtualPad(hub, document.body);

interface View {
  el: HTMLElement; gyro: HTMLCanvasElement; ang: HTMLCanvasElement; stats: HTMLElement; log: HTMLElement;
  hist: Sample[]; det: SwingDetector; angHist: number[]; intervals: number[]; lastT: number;
  /** ultimi ~12 s di campioni per le registrazioni */
  rec: Sample[]; backT: number; pad: Pad;
}
const REC_KEEP_MS = 12000;
const autoRec = document.getElementById('autorec') as HTMLInputElement;
const recInfo = document.getElementById('recinfo')!;
let savedCount = 0;

async function saveRecording(v: View, label: string, fromT: number, result?: unknown) {
  const samples = v.rec.filter((s) => s.t >= fromT).map(packSample);
  if (samples.length < 50) return;
  const i = v.pad.info;
  const rec: Recording = {
    version: 1, created: new Date().toISOString(), label,
    device: { name: v.pad.name, gyroMaxRange: v.det.gyroMaxRange, rateHz: i?.rateHz ?? 0, appVersion: i?.appVersion ?? 0 },
    result, samples,
  };
  try {
    const r = await fetch('/api/recordings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rec) });
    const { name } = await r.json();
    savedCount++;
    recInfo.textContent = `${savedCount} registrazioni salvate · ultima: recordings/${name}`;
  } catch (e) { recInfo.textContent = `errore nel salvataggio: ${e}`; }
}
const views = new Map<number, View>();
const HIST = 1000;

function view(p: Pad): View {
  let v = views.get(p.player);
  if (v) return v;
  const el = document.createElement('div');
  el.className = 'pad';
  el.innerHTML = `<div class="name"></div><div class="stats"></div>
    <div class="legend">Giroscopio (rad/s)<i style="background:#f55"></i>x<i style="background:#5f5"></i>y<i style="background:#59f"></i>z<i style="background:#fff"></i>|ω|</div>
    <canvas class="g" width="1200" height="160"></canvas>
    <div class="legend">Angolo swing (rad) e fase</div>
    <canvas class="a" width="1200" height="160"></canvas>
    <button class="save">Salva ultimi 12 s</button>
    <div class="log"></div>`;
  document.getElementById('pads')!.appendChild(el);
  const det = new SwingDetector();
  det.arm(true);
  v = {
    el, gyro: el.querySelector('canvas.g')!, ang: el.querySelector('canvas.a')!, stats: el.querySelector('.stats')!,
    log: el.querySelector('.log')!, hist: [], det, angHist: [], intervals: [], lastT: -1, rec: [], backT: -1, pad: p,
  };
  const vv = v;
  el.querySelector('button.save')!.addEventListener('click', () => saveRecording(vv, 'manuale', -Infinity));
  // registrazione automatica: da 1,5 s prima del backswing a 0,8 s dopo l'impatto/annullamento
  const autoSave = (label: string, result?: unknown) => {
    if (!autoRec.checked || vv.backT < 0) return;
    const from = vv.backT - 1500;
    setTimeout(() => saveRecording(vv, label, from, result), 800);
  };
  const log = v.log;
  const add = (s: string) => { log.textContent = `${new Date().toLocaleTimeString()}  ${s}\n` + log.textContent!.slice(0, 4000); };
  det.events = {
    ready: () => add('PRONTO'),
    unready: () => add('non pronto'),
    backswing: () => { vv.backT = vv.lastT; add('backswing'); },
    downswing: () => add('downswing'),
    cancel: (r) => { add(`annullato (${r})`); autoSave('annullato', { cancel: r }); },
    impact: (r) => {
      add(`IMPATTO  ω=${r.speed.toFixed(2)} rad/s  potenza=${(r.power * 100).toFixed(0)}%  faccia=${(r.faceAngle * 57.3).toFixed(1)}°  traiettoria=${(r.pathAngle * 57.3).toFixed(1)}°  ` +
        `backswing=${(r.backswing * 57.3).toFixed(0)}° (${r.backswingMs.toFixed(0)} ms)  downswing=${r.downswingMs.toFixed(0)} ms  tempo=${r.tempo.toFixed(1)}:1${r.saturated ? '  SATURATO (ricostruito)' : ''}`);
      autoSave('impatto', r);
    },
  };
  views.set(p.player, v);
  return v;
}

hub.onSamples((p, samples) => {
  const v = view(p);
  if (p.info) v.det.gyroMaxRange = p.info.gyroMaxRange;
  for (const s of samples) {
    if (v.lastT >= 0) { v.intervals.push(s.t - v.lastT); if (v.intervals.length > 500) v.intervals.shift(); }
    v.lastT = s.t;
    v.det.feed(s);
    v.rec.push(s);
    if (v.rec.length > 64 && s.t - v.rec[0].t > REC_KEEP_MS) v.rec.splice(0, 64);
    v.hist.push(s); if (v.hist.length > HIST) v.hist.shift();
    v.angHist.push(v.det.displayAngle); if (v.angHist.length > HIST) v.angHist.shift();
  }
});
hub.onButton((p, bit, down) => { if (down) view(p).log.textContent = `pulsante ${bit}\n` + view(p).log.textContent; });

function plot(c: HTMLCanvasElement, series: { data: number[]; color: string }[], range: number) {
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, c.width, c.height);
  g.strokeStyle = '#333'; g.beginPath(); g.moveTo(0, c.height / 2); g.lineTo(c.width, c.height / 2); g.stroke();
  for (const s of series) {
    g.strokeStyle = s.color; g.beginPath();
    s.data.forEach((y, i) => {
      const px = (i / HIST) * c.width, py = c.height / 2 - (y / range) * (c.height / 2);
      i ? g.lineTo(px, py) : g.moveTo(px, py);
    });
    g.stroke();
  }
}

function stat(label: string, value: string) { return `<div class="stat"><b>${value}</b><span>${label}</span></div>`; }

function frame() {
  document.getElementById('conn')!.textContent = hub.connected ? 'WS connesso' : 'WS disconnesso';
  for (const p of hub.connectedPads()) {
    const v = view(p);
    v.el.querySelector('.name')!.textContent = `Giocatore ${p.player + 1} — ${p.name}`;
    const iv = [...v.intervals].sort((a, b) => a - b);
    const med = iv.length ? iv[iv.length >> 1] : 0;
    const p99 = iv.length ? iv[Math.floor(iv.length * 0.99)] : 0;
    const i = p.info;
    v.stats.innerHTML =
      stat('frequenza (Hz)', i ? String(i.rateHz) : (med ? (1000 / med).toFixed(0) : '-')) +
      stat('intervallo mediano / p99 (ms)', `${med.toFixed(1)} / ${p99.toFixed(1)}`) +
      stat('RTT (ms)', i ? i.rttMs.toFixed(1) : '-') +
      stat('latenza tel→server (ms)', i ? i.latencyMs.toFixed(1) : '-') +
      stat('pacchetti persi (%)', i ? i.lossPct.toFixed(2) : '-') +
      stat('fondo scala gyro (rad/s)', i ? i.gyroMaxRange.toFixed(1) : '-') +
      stat('fase swing', v.det.phase) +
      stat('offset gyro residuo (°/s)', v.det.ahrs.offset.map((o) => (o * 57.3).toFixed(2)).join(' ')) +
      stat('accelerometro', v.det.ahrs.accelRejected ? 'ignorato' : 'usato') +
      stat('saturazione', v.det.ahrs.saturated ? 'SÌ' : 'no') +
      stat('app telefono', i ? (i.appVersion ? `v${i.appVersion}` : 'vecchia') : '-') +
      stat('pulsanti', p.buttons.toString(2).padStart(8, '0'));
    const h = v.hist;
    plot(v.gyro, [
      { data: h.map((s) => s.gx), color: '#f55' }, { data: h.map((s) => s.gy), color: '#5f5' },
      { data: h.map((s) => s.gz), color: '#59f' }, { data: h.map((s) => Math.hypot(s.gx, s.gy, s.gz)), color: '#fff' },
    ], 25);
    plot(v.ang, [{ data: v.angHist, color: '#fc4' }], 4);
  }
  requestAnimationFrame(frame);
}
frame();
