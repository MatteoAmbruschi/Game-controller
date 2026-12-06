// Controller virtuale (mouse + tastiera): genera campioni sintetici a 250 Hz che passano
// per lo stesso rilevatore di swing del telefono (stesso modello: "telefono puntato a terra").
//   Tieni premuto il mouse e trascina in giù = backswing, poi su veloce = colpo.
//   Movimento orizzontale durante lo swing = rotazione della faccia.
//   Frecce = croce, Invio/Spazio = A, Backspace/Esc = B, +/- = PLUS/MINUS.
import {
  BTN_A, BTN_B, BTN_DOWN, BTN_LEFT, BTN_MINUS, BTN_PLUS, BTN_RIGHT, BTN_UP, type Sample,
} from '../../../shared/protocol.ts';
import { type ControllerHub, KEYBOARD_PLAYER } from './controller.ts';
import { type Quat, gravityAccel, qMul } from '../input/quat.ts';

const RAD_PER_PX = 0.008;
const TWIST_PER_PX = 0.002;
// impugnatura naturale: asse lungo inclinato di 30° dalla verticale, schermo verso l'alto
const BASE: Quat = [Math.sin(Math.PI / 6), 0, 0, Math.cos(Math.PI / 6)];

export class VirtualPad {
  private hub: ControllerHub;
  private buttons = 0;
  private mouseDown = false;
  private theta = 0;
  private twist = 0;
  private sTheta = 0;
  private sTwist = 0;
  private lastY = 0;
  private lastX = 0;
  private t0 = performance.now();
  private lastTick = performance.now();
  private active = false;

  constructor(hub: ControllerHub, target: HTMLElement) {
    this.hub = hub;
    target.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.activate();
      this.mouseDown = true; this.lastY = e.clientY; this.lastX = e.clientX;
    });
    window.addEventListener('pointermove', (e) => {
      if (!this.mouseDown) return;
      this.theta += (e.clientY - this.lastY) * RAD_PER_PX;
      this.twist += (e.clientX - this.lastX) * TWIST_PER_PX;
      this.lastY = e.clientY; this.lastX = e.clientX;
    });
    // al rilascio la "mazza" torna dolcemente all'address
    window.addEventListener('pointerup', () => { this.mouseDown = false; this.theta = 0; this.twist = 0; });
    const keyMap: Record<string, number> = {
      ArrowUp: BTN_UP, ArrowDown: BTN_DOWN, ArrowLeft: BTN_LEFT, ArrowRight: BTN_RIGHT,
      Enter: BTN_A, ' ': BTN_A, Backspace: BTN_B, Escape: BTN_B, '+': BTN_PLUS, '-': BTN_MINUS, m: BTN_MINUS, M: BTN_MINUS,
    };
    window.addEventListener('keydown', (e) => {
      const b = keyMap[e.key];
      if (b === undefined) return;
      e.preventDefault();
      this.activate();
      this.buttons |= b;
    });
    window.addEventListener('keyup', (e) => { const b = keyMap[e.key]; if (b !== undefined) this.buttons &= ~b; });
    setInterval(() => this.tick(), 4);
  }

  activate() { this.active = true; }

  private tick() {
    if (!this.active) return;
    const now = performance.now();
    const dt = Math.max(0.001, (now - this.lastTick) / 1000);
    this.lastTick = now;
    // filtro: i pointermove arrivano a ~60-120 Hz; il ritorno senza mouse è lento (nessun colpo)
    const k = 1 - Math.exp(-dt / (this.mouseDown ? 0.012 : 0.35));
    const nTheta = this.sTheta + (this.theta - this.sTheta) * k;
    const nTwist = this.sTwist + (this.twist - this.sTwist) * k;
    const gx = (nTheta - this.sTheta) / dt;
    const gy = -(nTwist - this.sTwist) / dt;
    this.sTheta = nTheta; this.sTwist = nTwist;
    const qs: Quat = [Math.sin(nTheta / 2), 0, 0, Math.cos(nTheta / 2)];
    const qt: Quat = [0, Math.sin(-nTwist / 2), 0, Math.cos(-nTwist / 2)];
    const q = qMul(qMul(BASE, qs), qt);
    const a = gravityAccel(q);
    const sample: Sample = {
      t: now - this.t0,
      qx: q[0], qy: q[1], qz: q[2], qw: q[3],
      gx, gy, gz: 0,
      ax: a[0], ay: a[1], az: a[2],
    };
    this.hub.ingest(KEYBOARD_PLAYER, this.buttons, [sample], true);
  }
}
