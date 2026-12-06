// Client WebSocket verso il server: riceve i campioni dei telefoni e i dati di stato,
// invia vibrazioni e testi. I campioni vengono consegnati subito (nell'handler del
// messaggio, non nel frame di rendering) così l'impatto è rilevato col minimo ritardo.
import {
  BTN_A, decodeWsSamples, type ClientMsg, type ControllerInfo, type RumbleFx, type Sample, type ServerMsg,
} from '../../../shared/protocol.ts';

export const KEYBOARD_PLAYER = 9;

export class Pad {
  player: number;
  info: ControllerInfo | null = null;
  buttons = 0;
  last: Sample | null = null;
  connected = true;
  virtual: boolean;
  constructor(player: number, virtual = false) { this.player = player; this.virtual = virtual; }
  get name() { return this.virtual ? 'Mouse/Tastiera' : this.info?.name ?? `Telefono ${this.player + 1}`; }
  held(mask: number) { return (this.buttons & mask) !== 0; }
  get aHeld() { return this.held(BTN_A); }
}

type Listener<A extends unknown[]> = (...a: A) => void;

export class ControllerHub {
  pads = new Map<number, Pad>();
  lanUrls: string[] = [];
  apkAvailable = false;
  connected = false;
  private ws: WebSocket | null = null;
  private sampleL: Listener<[Pad, Sample[]]>[] = [];
  private buttonL: Listener<[Pad, number, boolean]>[] = [];
  private listL: Listener<[]>[] = [];

  connect(url?: string) {
    const proto = globalThis.location?.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(url ?? `${proto}://${location.host}/ws`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => { this.connected = true; this.emitList(); };
    ws.onclose = () => {
      this.connected = false;
      for (const p of this.pads.values()) if (!p.virtual) p.connected = false;
      this.emitList();
      setTimeout(() => this.connect(url), 1000);
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') {
        const m = decodeWsSamples(ev.data as ArrayBuffer);
        if (m) this.ingest(m.player, m.buttons, m.samples);
        return;
      }
      const msg = JSON.parse(ev.data) as ServerMsg;
      if (msg.t === 'hello') { this.lanUrls = msg.lanUrls; this.apkAvailable = msg.apkAvailable; this.emitList(); }
      if (msg.t === 'controllers') {
        const seen = new Set<number>();
        for (const info of msg.list) {
          seen.add(info.player);
          let p = this.pads.get(info.player);
          if (!p) { p = new Pad(info.player); this.pads.set(info.player, p); }
          p.info = info; p.connected = info.connected;
        }
        for (const p of this.pads.values()) if (!p.virtual && !seen.has(p.player)) p.connected = false;
        this.emitList();
      }
    };
  }

  /** Inserisce campioni (dal WS o da un controller virtuale) e genera eventi pulsante. */
  ingest(player: number, buttons: number, samples: Sample[], virtual = false) {
    let p = this.pads.get(player);
    if (!p) { p = new Pad(player, virtual); this.pads.set(player, p); this.emitList(); }
    if (!p.connected) { p.connected = true; this.emitList(); }
    const prev = p.buttons;
    p.buttons = buttons;
    if (samples.length) p.last = samples[samples.length - 1];
    if (prev !== buttons) {
      for (let bit = 1; bit <= 128; bit <<= 1) {
        const was = (prev & bit) !== 0, is = (buttons & bit) !== 0;
        if (was !== is) for (const l of this.buttonL) l(p, bit, is);
      }
    }
    if (samples.length) for (const l of this.sampleL) l(p, samples);
  }

  onSamples(l: Listener<[Pad, Sample[]]>) { this.sampleL.push(l); }
  onButton(l: Listener<[Pad, number, boolean]>) { this.buttonL.push(l); }
  onList(l: Listener<[]>) { this.listL.push(l); }
  private emitList() { for (const l of this.listL) l(); }

  connectedPads(): Pad[] {
    return [...this.pads.values()].filter((p) => p.connected).sort((a, b) => a.player - b.player);
  }

  private send(m: ClientMsg) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)); }
  rumble(player: number, ms: number, amp = 200) { if (player !== KEYBOARD_PLAYER) this.send({ t: 'rumble', player, ms, amp }); }
  /** vibrazione a effetto (forma d'onda nel telefono), intensità 0..1 */
  fx(player: number, fx: RumbleFx, intensity = 1) { if (player !== KEYBOARD_PLAYER) this.send({ t: 'fx', player, fx, intensity }); }
  text(player: number, text: string) { if (player !== KEYBOARD_PLAYER) this.send({ t: 'text', player, text }); }
}
