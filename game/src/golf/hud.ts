// Interfaccia a schermo (DOM sopra il canvas WebGL). Testi grandi: leggibili dal divano.
import type { Course } from './course.ts';
import type { SwingDetector, SwingProfile } from '../input/swing.ts';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

export interface HudPlayer { name: string; color: number; total: number; toPar: number; active: boolean; holed: boolean; strokes: number }

export class Hud {
  private tl = $('#hud-tl');
  private bl = $('#hud-bl');
  private br = $('#hud-br');
  private hint = $('#hud-hint');
  private banner = $('#banner');
  private power = $('#power');
  private overlay = $('#overlay');
  private handoverBox = $('#handover');
  private map = $<HTMLCanvasElement>('#minimap');
  private wind = $<HTMLCanvasElement>('#wind');
  private net = $('#hud-net');
  private gauge = $<HTMLCanvasElement>('#gauge');
  private gaugeLabel = $('#gauge-label');
  private lastPower = 0;
  private bannerTimer = 0;
  private powerTimer = 0;

  hole(n: number, total: number, par: number, length: number, strokes: number, dist: number, lie: string) {
    this.tl.innerHTML = `<div class="big">Buca ${n}${total > 1 ? `<small>/${total}</small>` : ' <small>· pilota</small>'}</div>
      <div>Par ${par} · ${Math.round(length)} m</div>
      <div>Colpi: <b>${strokes}</b></div>
      <div>Alla buca: <b>${dist < 10 ? dist.toFixed(1) : Math.round(dist)} m</b></div>
      <div class="lie">${lie}</div>`;
  }

  club(name: string, carry: string, aimDeg: number) {
    this.bl.querySelector('.club')!.innerHTML = `<div class="big">${name}</div><div>${carry}</div><div class="dim">◀ ▶ mira ${aimDeg >= 0 ? '+' : ''}${aimDeg.toFixed(0)}° · ▲▼ mazza</div>`;
  }

  setWind(wx: number, wz: number, camYaw: number) {
    const sp = Math.hypot(wx, wz);
    const g = this.wind.getContext('2d')!;
    const s = this.wind.width;
    g.clearRect(0, 0, s, s);
    g.fillStyle = 'rgba(0,0,0,0.35)'; g.beginPath(); g.arc(s / 2, s / 2, s / 2 - 2, 0, 7); g.fill();
    // direzione del vento relativa alla vista: in alto = verso dove guarda la telecamera
    const a = Math.atan2(wx, -wz) - camYaw;
    g.save(); g.translate(s / 2, s / 2); g.rotate(a);
    g.fillStyle = sp < 0.5 ? '#aaa' : '#7fd4ff';
    g.beginPath(); g.moveTo(0, -s * 0.36); g.lineTo(s * 0.16, s * 0.05); g.lineTo(s * 0.05, s * 0.05);
    g.lineTo(s * 0.05, s * 0.32); g.lineTo(-s * 0.05, s * 0.32); g.lineTo(-s * 0.05, s * 0.05); g.lineTo(-s * 0.16, s * 0.05); g.fill();
    g.restore();
    this.bl.querySelector('.windtxt')!.textContent = `Vento ${(sp * 3.6).toFixed(0)} km/h`;
  }

  players(list: HudPlayer[]) {
    this.br.innerHTML = list.map((p) => {
      const tp = p.toPar === 0 ? 'E' : p.toPar > 0 ? `+${p.toPar}` : String(p.toPar);
      return `<div class="pl ${p.active ? 'active' : ''}" style="--c:#${p.color.toString(16).padStart(6, '0')}">
        <i></i><span>${p.name}</span><b>${p.holed ? '✓' : p.strokes}</b><em>${tp}</em></div>`;
    }).join('');
  }

  /** Indicatore dello swing in tempo reale: mazza, stato "pronto", potenza durante il downswing. */
  swingGauge(det: SwingDetector, prof: SwingProfile) {
    const cv = this.gauge, g = cv.getContext('2d')!;
    const W = cv.width, H = cv.height, cx = W / 2, cy = 26, R = H - 44;
    cv.parentElement!.classList.add('show');
    g.clearRect(0, 0, W, H);
    const ready = det.phase === 'ready';
    const swinging = det.phase === 'backswing' || det.phase === 'downswing';
    // arco di riferimento (da giù verso dietro e verso avanti)
    const toXY = (a: number, r: number) => [cx + Math.sin(a) * r, cy + Math.cos(a) * r] as const;
    g.lineWidth = 10; g.lineCap = 'round';
    g.strokeStyle = 'rgba(255,255,255,0.15)';
    g.beginPath(); g.arc(cx, cy, R, Math.PI / 2 - Math.PI * 0.95, Math.PI / 2 + Math.PI * 0.95); g.stroke();
    // backswing raggiunto
    if (det.maxBack > 0.02 && (swinging || det.phase === 'follow')) {
      g.strokeStyle = det.maxBack >= prof.minBackswing ? 'rgba(255,214,10,0.8)' : 'rgba(255,255,255,0.4)';
      g.beginPath(); g.arc(cx, cy, R, Math.PI / 2 - Math.min(det.maxBack, Math.PI * 0.95), Math.PI / 2); g.stroke();
    }
    // soglia minima di backswing
    const [mx, my] = toXY(-prof.minBackswing, R);
    g.fillStyle = 'rgba(255,255,255,0.7)'; g.beginPath(); g.arc(mx, my, 3, 0, 7); g.fill();
    // mazza (segue il telefono): angolo positivo = backswing, disegnato a sinistra
    const a = -det.displayAngle;
    const [hx, hy] = toXY(a, R);
    const col = ready ? '#4cd964' : swinging ? '#ffd60a' : det.phase === 'follow' ? '#ff9f0a' : '#9aa';
    g.strokeStyle = col; g.lineWidth = 6;
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(hx, hy); g.stroke();
    g.fillStyle = col; g.beginPath(); g.arc(hx, hy, 9, 0, 7); g.fill();
    g.fillStyle = '#fff'; g.beginPath(); g.arc(cx, cy, 6, 0, 7); g.fill();
    // anello di avanzamento verso "pronto"
    if (det.phase === 'idle' && det.readyProgress > 0) {
      g.strokeStyle = '#4cd964'; g.lineWidth = 4;
      g.beginPath(); g.arc(cx, cy, 14, -Math.PI / 2, -Math.PI / 2 + det.readyProgress * Math.PI * 2); g.stroke();
    }
    let label = '';
    if (det.phase === 'idle') label = det.pointingDown ? 'Fermo un attimo…' : 'Impugna come una mazza';
    else if (ready) label = '<b class="ok">PRONTO</b> — swing!';
    else if (det.phase === 'backswing') label = `Backswing ${(det.maxBack * 57.3).toFixed(0)}°`;
    else if (det.phase === 'downswing') {
      this.lastPower = det.liveSpeed / det.fullSpeed;
      label = `<b>${Math.round(this.lastPower * 100)}%</b>`;
    } else label = `<b>${Math.round(this.lastPower * 100)}%</b>`;
    if (this.gaugeLabel.innerHTML !== label) this.gaugeLabel.innerHTML = label;
  }

  /** potenza definitiva del colpo, mostrata dall'indicatore dopo l'impatto */
  setShotPower(p: number) { this.lastPower = p; }

  hideGauge() { this.gauge.parentElement!.classList.remove('show'); }

  netStats(text: string) { this.net.textContent = text; }

  setHint(text: string) { this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }

  showBanner(html: string, ms = 2500) {
    this.banner.innerHTML = html;
    this.banner.classList.add('show');
    clearTimeout(this.bannerTimer);
    if (ms > 0) this.bannerTimer = window.setTimeout(() => this.banner.classList.remove('show'), ms);
  }
  hideBanner() { this.banner.classList.remove('show'); }

  /** Cambio giocatore sullo stesso telefono: resta a tutto schermo finché non si preme A. */
  handover(name: string, color: number) {
    const c = '#' + color.toString(16).padStart(6, '0');
    this.handoverBox.style.setProperty('--c', c);
    this.handoverBox.innerHTML = `<div class="box"><div class="who">Tocca a ${name}</div>
      <div class="pass">Passa il telefono a ${name}</div><div class="btn"><b>A</b>Premi A per giocare</div></div>`;
    this.handoverBox.classList.add('show');
  }
  hideHandover() { this.handoverBox.classList.remove('show'); }

  showPower(power: number, shape: string, speedKmh: number, extra = '') {
    const pct = Math.round(power * 100);
    const face = shape;
    this.power.innerHTML = `<div class="bar"><div style="width:${Math.min(100, pct)}%" class="${pct > 100 ? 'over' : ''}"></div></div>
      <div class="row"><b>${pct}%</b><span>${face}</span><span>${speedKmh.toFixed(0)} km/h</span></div>${extra ? `<div class="dim">${extra}</div>` : ''}`;
    this.power.classList.add('show');
    clearTimeout(this.powerTimer);
    this.powerTimer = window.setTimeout(() => this.power.classList.remove('show'), 4500);
  }

  showHud(on: boolean) { document.body.classList.toggle('playing', on); }

  showOverlay(html: string) { this.overlay.innerHTML = html; this.overlay.classList.add('show'); }
  hideOverlay() { this.overlay.classList.remove('show'); }

  /** Minimappa: texture della buca, palle, bandiera e linea di mira. */
  minimap(course: Course, src: HTMLCanvasElement | null, balls: { x: number; z: number; color: number; active: boolean }[], aim: { x: number; z: number; yaw: number; len: number } | null) {
    const cv = this.map;
    const W = course.xMax - course.xMin, H = course.dMax - course.dMin;
    const maxW = 150, maxH = Math.min(320, window.innerHeight * 0.42);
    const s = Math.min(maxW / W, maxH / H);
    const w = Math.round(W * s), h = Math.round(H * s);
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    const g = cv.getContext('2d')!;
    if (src) g.drawImage(src, 0, 0, w, h); else { g.fillStyle = '#2a4a20'; g.fillRect(0, 0, w, h); }
    const zMax = -course.dMin;
    const X = (x: number) => (x - course.xMin) * s, Y = (z: number) => (zMax - z) * s;
    if (aim) {
      g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 1.5; g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(X(aim.x), Y(aim.z));
      g.lineTo(X(aim.x + Math.sin(aim.yaw) * aim.len), Y(aim.z - Math.cos(aim.yaw) * aim.len)); g.stroke();
      g.setLineDash([]);
    }
    g.fillStyle = '#e8312a'; g.beginPath(); g.arc(X(course.pin.x), Y(course.pin.z), 3.5, 0, 7); g.fill();
    for (const b of balls) {
      g.fillStyle = '#fff'; g.beginPath(); g.arc(X(b.x), Y(b.z), b.active ? 4.5 : 3.5, 0, 7); g.fill();
      g.fillStyle = '#' + b.color.toString(16).padStart(6, '0'); g.beginPath(); g.arc(X(b.x), Y(b.z), b.active ? 3 : 2.2, 0, 7); g.fill();
    }
  }
}
