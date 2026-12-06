// Simula un telefono controller: HELLO, risposta ai PING e flusso SENS a 400 Hz con uno swing ogni 6 s.
// Uso: node scripts/sim-phone.ts [host] [peak rad/s]
import dgram from 'node:dgram';
import { buildPacket, parseHeader } from '../server/src/udp.ts';
import { HEADER_SIZE, SAMPLE_SIZE, T_HELLO, T_PING, T_PONG, T_RUMBLE, T_SENS, T_TEXT, T_WELCOME, UDP_PORT, BTN_A, type Sample } from '../shared/protocol.ts';
import { synthSwing } from '../game/src/input/synth.ts';

const host = process.argv[2] ?? '127.0.0.1';
const peak = Number(process.argv[3] ?? 16);
const id = 0x51300000 + Math.floor(Math.random() * 0xffff);
const sock = dgram.createSocket('udp4');
const t0 = process.hrtime.bigint();
const nowNs = () => process.hrtime.bigint() - t0 + 1_000_000_000n;
let seq = 0, outSeq = 0, welcomed = false;

sock.on('message', (msg) => {
  const h = parseHeader(msg);
  if (!h || h.id !== id) return;
  if (h.type === T_WELCOME) { if (!welcomed) console.log(`WELCOME: giocatore ${msg[HEADER_SIZE] + 1}`); welcomed = true; }
  if (h.type === T_PING) {
    const p = Buffer.alloc(16);
    p.writeDoubleLE(msg.readDoubleLE(HEADER_SIZE), 0);
    p.writeBigInt64LE(nowNs(), 8);
    sock.send(buildPacket(T_PONG, id, outSeq++, p), UDP_PORT, host);
  }
  if (h.type === T_RUMBLE) console.log(`RUMBLE ${msg.readUInt16LE(HEADER_SIZE)} ms amp ${msg[HEADER_SIZE + 2]}`);
  if (h.type === T_TEXT) console.log(`TEXT: ${msg.subarray(HEADER_SIZE + 1, HEADER_SIZE + 1 + msg[HEADER_SIZE]).toString()}`);
});

function hello() {
  const name = Buffer.from('Simulatore');
  const p = Buffer.alloc(5 + name.length);
  p.writeFloatLE(34.9, 0); p[4] = name.length; name.copy(p, 5);
  sock.send(buildPacket(T_HELLO, id, outSeq++, p), UDP_PORT, host);
}
setInterval(hello, 1000); hello();

const ring: { t: bigint; s: Sample }[] = [];
function send(s: Sample, buttons: number) {
  ring.push({ t: nowNs(), s }); if (ring.length > 3) ring.shift();
  const cur = seq++;
  if (!welcomed) return;
  const payload = Buffer.alloc(4 + ring.length * SAMPLE_SIZE);
  payload.writeUInt16LE(buttons, 0); payload[2] = ring.length;
  ring.forEach((r, i) => {
    const o = 4 + i * SAMPLE_SIZE;
    payload.writeBigInt64LE(r.t, o);
    [r.s.qx, r.s.qy, r.s.qz, r.s.qw, r.s.gx, r.s.gy, r.s.gz, r.s.ax, r.s.ay, r.s.az].forEach((v, k) => payload.writeFloatLE(v, o + 8 + k * 4));
  });
  sock.send(buildPacket(T_SENS, id, cur, payload), UDP_PORT, host);
}

// script: telefono fermo puntato a terra, poi uno swing ogni 6 s
let script: { s: Sample; a: boolean }[] = [];
let k = 0;
// fermo all'address: impugnatura a 30° (Rx 60°), accelerometro = gravità vista dal telefono
const idle: Sample = { t: 0, qx: Math.sin(Math.PI / 6), qy: 0, qz: 0, qw: Math.cos(Math.PI / 6), gx: 0, gy: 0, gz: 0, ax: 0, ay: 9.81 * Math.sin(Math.PI / 3), az: 9.81 * Math.cos(Math.PI / 3) };
setInterval(() => {
  const sw = synthSwing({ peak, twistDeg: (Math.random() - 0.5) * 10 });
  // breve pressione di A all'inizio (avvia la partita dal titolo / salta i risultati), poi swing senza pulsanti
  script = sw.samples.map((s, i) => ({ s, a: i < 40 }));
  k = 0;
  console.log(`swing (picco ${peak} rad/s)`);
}, 6000);
// 400 Hz: invio a blocchi per compensare la granularità dei timer
let next = performance.now();
setInterval(() => {
  const now = performance.now();
  while (next <= now) {
    next += 2.5;
    const step = k < script.length ? script[k++] : { s: idle, a: false };
    send(step.s, step.a ? BTN_A : 0);
  }
}, 1);
console.log(`Simulatore controller ${id.toString(16)} -> ${host}:${UDP_PORT}`);
