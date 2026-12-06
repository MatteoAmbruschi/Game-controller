// Ricezione UDP dei controller (telefoni). Parsing, dedup dei campioni ridondanti,
// heartbeat, ping/RTT, sincronizzazione clock.
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import {
  CAP_RUMBLE_FX, FX_FALLBACK, HEADER_SIZE, MAGIC0, MAGIC1, SAMPLE_SIZE, T_HELLO, T_PING, T_PONG, T_RUMBLE,
  T_RUMBLE_FX, T_SENS, T_TEXT, T_WELCOME, UDP_PORT, VERSION, type ControllerInfo, type RumbleFx, type Sample,
} from '../../shared/protocol.ts';

export const PLAYER_COLORS: [number, number, number][] = [
  [235, 64, 52], [52, 120, 235], [46, 180, 80], [240, 190, 40],
];
const MAX_PLAYERS = 4;
const TIMEOUT_MS = 3000;

export interface Header { type: number; id: number; seq: number }

export function parseHeader(buf: Buffer): Header | null {
  if (buf.length < HEADER_SIZE || buf[0] !== MAGIC0 || buf[1] !== MAGIC1 || buf[2] !== VERSION) return null;
  return { type: buf[3], id: buf.readUInt32LE(4), seq: buf.readUInt32LE(8) };
}

export interface SensPacket { buttons: number; samples: { seq: number; s: Sample }[] }

/** SENS: header(seq = seq dell'ultimo campione) + u16 buttons + u8 count + u8 pad + count campioni (dal più vecchio). */
export function parseSens(buf: Buffer, h: Header): SensPacket | null {
  if (buf.length < HEADER_SIZE + 4) return null;
  const buttons = buf.readUInt16LE(HEADER_SIZE);
  const count = buf[HEADER_SIZE + 2];
  let o = HEADER_SIZE + 4;
  if (buf.length < o + count * SAMPLE_SIZE) return null;
  const samples: { seq: number; s: Sample }[] = [];
  for (let i = 0; i < count; i++) {
    const tNs = buf.readBigInt64LE(o);
    samples.push({
      seq: h.seq - (count - 1 - i),
      s: {
        t: Number(tNs / 1000n) / 1000,
        qx: buf.readFloatLE(o + 8), qy: buf.readFloatLE(o + 12), qz: buf.readFloatLE(o + 16), qw: buf.readFloatLE(o + 20),
        gx: buf.readFloatLE(o + 24), gy: buf.readFloatLE(o + 28), gz: buf.readFloatLE(o + 32),
        ax: buf.readFloatLE(o + 36), ay: buf.readFloatLE(o + 40), az: buf.readFloatLE(o + 44),
      },
    });
    o += SAMPLE_SIZE;
  }
  return { buttons, samples };
}

export function buildPacket(type: number, id: number, seq: number, payload: Buffer = Buffer.alloc(0)): Buffer {
  const b = Buffer.alloc(HEADER_SIZE + payload.length);
  b[0] = MAGIC0; b[1] = MAGIC1; b[2] = VERSION; b[3] = type;
  b.writeUInt32LE(id >>> 0, 4); b.writeUInt32LE(seq >>> 0, 8);
  payload.copy(b, HEADER_SIZE);
  return b;
}

/** Tiene traccia di quali campioni sono già stati inoltrati (ridondanza x3) e dei persi. */
export class SeqTracker {
  last = -1;
  received = 0;
  lost = 0;
  /** Ritorna true se il campione è nuovo. */
  accept(seq: number): boolean {
    if (this.last >= 0 && seq <= this.last) {
      // riavvio dell'app sul telefono: seq ricomincia da 0
      if (this.last - seq > 10000) { this.last = seq; this.received++; return true; }
      return false;
    }
    if (this.last >= 0 && seq > this.last + 1) this.lost += seq - this.last - 1;
    this.last = seq;
    this.received++;
    return true;
  }
  lossPct(): number {
    const tot = this.received + this.lost;
    return tot ? (this.lost / tot) * 100 : 0;
  }
  resetStats() { this.received = 0; this.lost = 0; }
}

export class Controller {
  id: number;
  player: number;
  name = 'Telefono';
  address = '';
  port = 0;
  lastSeen = 0;
  connected = true;
  gyroMaxRange = 34.9;
  caps = 0;
  appVersion = 0;
  buttons = 0;
  seq = new SeqTracker();
  rttMs = 0;
  /** offset = clockTelefono(ms) - clockServer(ms), stimato dal ping con RTT minimo */
  clockOffset: number | null = null;
  private bestRtt = Infinity;
  private bestRttAge = 0;
  latencyMs = 0;
  rateHz = 0;
  private rateCount = 0;
  private rateT0 = performance.now();
  outSeq = 0;

  constructor(id: number, player: number) { this.id = id; this.player = player; }

  noteSamples(n: number, now: number) {
    this.rateCount += n;
    const dt = now - this.rateT0;
    if (dt >= 1000) { this.rateHz = (this.rateCount * 1000) / dt; this.rateCount = 0; this.rateT0 = now; }
  }

  notePong(sentServerMs: number, phoneMs: number, now: number) {
    const rtt = now - sentServerMs;
    this.rttMs = this.rttMs ? this.rttMs * 0.8 + rtt * 0.2 : rtt;
    // L'offset dal ping con RTT minimo è il più affidabile; si aggiorna lentamente.
    this.bestRttAge++;
    if (rtt <= this.bestRtt || this.bestRttAge > 40) {
      this.bestRtt = rtt; this.bestRttAge = 0;
      this.clockOffset = phoneMs - (sentServerMs + rtt / 2);
    }
  }

  info(): ControllerInfo {
    return {
      player: this.player, id: this.id, name: this.name, address: this.address, connected: this.connected,
      gyroMaxRange: this.gyroMaxRange, rateHz: Math.round(this.rateHz), rttMs: +this.rttMs.toFixed(2),
      lossPct: +this.seq.lossPct().toFixed(2), latencyMs: +this.latencyMs.toFixed(2),
      caps: this.caps, appVersion: this.appVersion,
    };
  }
}

export interface UdpEvents {
  samples: [Controller, Sample[]];
  change: [];
}

export class UdpHub extends EventEmitter<UdpEvents> {
  sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  controllers = new Map<number, Controller>();
  private timer?: NodeJS.Timeout;

  start(port = UDP_PORT): Promise<void> {
    this.sock.on('message', (msg, rinfo) => this.onMessage(msg, rinfo));
    this.timer = setInterval(() => this.tick(), 250);
    return new Promise((res, rej) => {
      this.sock.once('error', rej);
      this.sock.bind(port, '0.0.0.0', () => {
        this.sock.setBroadcast(true);
        try { this.sock.setRecvBufferSize(1 << 20); } catch { /* ignore */ }
        res();
      });
    });
  }

  stop() { clearInterval(this.timer); this.sock.close(); }

  private freePlayer(): number {
    const used = new Set([...this.controllers.values()].filter((c) => c.connected).map((c) => c.player));
    for (let p = 0; p < MAX_PLAYERS; p++) if (!used.has(p)) return p;
    return -1;
  }

  private onMessage(msg: Buffer, rinfo: dgram.RemoteInfo) {
    const h = parseHeader(msg);
    if (!h) return;
    const now = performance.now();
    let c = this.controllers.get(h.id);
    if (!c) {
      if (h.type !== T_HELLO && h.type !== T_SENS) return;
      const p = this.freePlayer();
      if (p < 0) return;
      c = new Controller(h.id, p);
      this.controllers.set(h.id, c);
      console.log(`[udp] nuovo controller ${h.id.toString(16)} da ${rinfo.address} -> giocatore ${p + 1}`);
    }
    if (!c.connected) {
      const used = [...this.controllers.values()].some((o) => o !== c && o.connected && o.player === c!.player);
      if (used) { const p = this.freePlayer(); if (p < 0) return; c.player = p; }
      c.connected = true;
      c.seq.resetStats();
      console.log(`[udp] controller ${h.id.toString(16)} riconnesso (giocatore ${c.player + 1})`);
      this.emit('change');
    }
    const addrChanged = c.address !== rinfo.address || c.port !== rinfo.port;
    c.address = rinfo.address; c.port = rinfo.port; c.lastSeen = now;

    switch (h.type) {
      case T_HELLO: {
        // payload: f32 gyroMaxRange, u8 nameLen, name, [u8 caps, u16 versionCode] (app >= 1.2)
        if (msg.length >= HEADER_SIZE + 5) {
          c.gyroMaxRange = msg.readFloatLE(HEADER_SIZE);
          const len = msg[HEADER_SIZE + 4];
          const end = HEADER_SIZE + 5 + len;
          c.name = msg.subarray(HEADER_SIZE + 5, end).toString('utf8') || c.name;
          if (msg.length >= end + 3) { c.caps = msg[end]; c.appVersion = msg.readUInt16LE(end + 1); }
        }
        this.sendWelcome(c);
        this.sendPing(c);
        if (addrChanged) this.emit('change');
        break;
      }
      case T_SENS: {
        const p = parseSens(msg, h);
        if (!p) return;
        c.buttons = p.buttons;
        const fresh: Sample[] = [];
        for (const { seq, s } of p.samples) if (c.seq.accept(seq)) fresh.push(s);
        if (fresh.length) {
          c.noteSamples(fresh.length, now);
          if (c.clockOffset !== null) {
            const last = fresh[fresh.length - 1];
            const lat = now - (last.t - c.clockOffset);
            c.latencyMs = c.latencyMs ? c.latencyMs * 0.95 + lat * 0.05 : lat;
          }
          this.emit('samples', c, fresh);
        }
        break;
      }
      case T_PONG: {
        // payload: f64 serverMs (eco), i64 phoneNs
        if (msg.length < HEADER_SIZE + 16) return;
        const sent = msg.readDoubleLE(HEADER_SIZE);
        const phoneMs = Number(msg.readBigInt64LE(HEADER_SIZE + 8) / 1000n) / 1000;
        c.notePong(sent, phoneMs, now);
        break;
      }
    }
  }

  private send(c: Controller, type: number, payload?: Buffer) {
    if (!c.connected || !c.address) return;
    this.sock.send(buildPacket(type, c.id, c.outSeq++, payload), c.port, c.address);
  }

  private sendWelcome(c: Controller) {
    // payload: u8 player, u8 r, u8 g, u8 b, u16 rtt*10
    const b = Buffer.alloc(6);
    const col = PLAYER_COLORS[c.player % PLAYER_COLORS.length];
    b[0] = c.player; b[1] = col[0]; b[2] = col[1]; b[3] = col[2];
    b.writeUInt16LE(Math.min(65535, Math.round(c.rttMs * 10)), 4);
    this.send(c, T_WELCOME, b);
  }

  private sendPing(c: Controller) {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(performance.now(), 0);
    this.send(c, T_PING, b);
  }

  rumble(player: number, ms: number, amp: number) {
    const c = this.byPlayer(player);
    if (!c) return;
    const b = Buffer.alloc(3);
    b.writeUInt16LE(Math.max(1, Math.min(2000, ms | 0)), 0);
    b[2] = Math.max(1, Math.min(255, amp | 0));
    this.send(c, T_RUMBLE, b);
  }

  /** effetto di vibrazione; per le app vecchie una vibrazione semplice equivalente */
  fx(player: number, fx: RumbleFx, intensity: number) {
    const c = this.byPlayer(player);
    if (!c || !FX_FALLBACK[fx]) return;
    const k = Math.max(0, Math.min(1, intensity));
    if (c.caps & CAP_RUMBLE_FX) {
      this.send(c, T_RUMBLE_FX, Buffer.from([fx, Math.max(1, Math.round(k * 255))]));
      return;
    }
    const [ms, amp] = FX_FALLBACK[fx];
    this.rumble(player, ms, Math.max(40, amp * (0.4 + 0.6 * k)));
  }

  text(player: number, text: string) {
    const c = this.byPlayer(player);
    if (!c) return;
    const t = Buffer.from(text.slice(0, 120), 'utf8');
    const b = Buffer.alloc(1 + t.length);
    b[0] = t.length; t.copy(b, 1);
    // doppio invio: il telefono ignora i duplicati identici
    this.send(c, T_TEXT, b);
    this.send(c, T_TEXT, b);
  }

  byPlayer(player: number): Controller | undefined {
    for (const c of this.controllers.values()) if (c.connected && c.player === player) return c;
    return undefined;
  }

  private pingPhase = 0;
  private tick() {
    const now = performance.now();
    let changed = false;
    for (const c of this.controllers.values()) {
      if (c.connected && now - c.lastSeen > TIMEOUT_MS) {
        c.connected = false; changed = true;
        console.log(`[udp] controller ${c.id.toString(16)} (giocatore ${c.player + 1}) disconnesso`);
      }
      if (c.connected) this.sendPing(c);
    }
    if (++this.pingPhase % 4 === 0 || changed) this.emit('change');
  }

  list(): ControllerInfo[] {
    return [...this.controllers.values()].filter((c) => c.connected).sort((a, b) => a.player - b.player).map((c) => c.info());
  }
}
