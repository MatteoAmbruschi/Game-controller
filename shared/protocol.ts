// Protocollo condiviso. Vedi protocol/PROTOCOL.md per la descrizione completa.
// Tutti i valori binari sono little-endian.

export const UDP_PORT = 47800;
export const HTTP_PORT = 8080;

export const MAGIC0 = 0x53; // 'S'
export const MAGIC1 = 0x57; // 'W'
export const VERSION = 1;
export const HEADER_SIZE = 12; // magic(2) ver(1) type(1) controllerId(u32) seq(u32)

// Telefono -> PC
export const T_HELLO = 0x01;
export const T_SENS = 0x02;
export const T_PONG = 0x04;
// PC -> Telefono
export const T_WELCOME = 0x10;
export const T_PING = 0x11;
export const T_RUMBLE = 0x12;
export const T_TEXT = 0x13;
export const T_RUMBLE_FX = 0x14;

/** Capacità annunciate dal telefono nell'HELLO (app ≥ 1.2) */
export const CAP_RUMBLE_FX = 1;

/** Effetti di vibrazione (RUMBLE_FX): forme d'onda predefinite nell'app, scalate dall'intensità. */
export const FX_TICK = 1;    // "pronto": click secco
export const FX_IMPACT = 2;  // impatto: colpo pieno + coda che si smorza
export const FX_SWEET = 3;   // impatto nel punto dolce: colpo netto e pulito
export const FX_FAIL = 4;    // acqua / fuori limite: due colpi sordi
export const FX_SUCCESS = 5; // in buca: tre impulsi crescenti
export const FX_TURN = 6;    // tocca a te: doppio tocco leggero
export type RumbleFx = 1 | 2 | 3 | 4 | 5 | 6;
/** Equivalente semplice (ms, ampiezza) per le app che non supportano RUMBLE_FX */
export const FX_FALLBACK: Record<RumbleFx, [number, number]> = {
  1: [30, 120], 2: [110, 230], 3: [70, 255], 4: [250, 180], 5: [350, 220], 6: [40, 150],
};

/** Dimensione di un campione nel pacchetto SENS: t_ns(i64) + quat(4f) + gyro(3f) + accel(3f) */
export const SAMPLE_SIZE = 8 + 40;

// Bitmask pulsanti
export const BTN_A = 1;
export const BTN_B = 2;
export const BTN_UP = 4;
export const BTN_DOWN = 8;
export const BTN_LEFT = 16;
export const BTN_RIGHT = 32;
export const BTN_PLUS = 64;
export const BTN_MINUS = 128;

/** Campione sensore. Unità: t in ms (clock del telefono), quat (x,y,z,w), gyro rad/s, accel m/s^2. */
export interface Sample {
  t: number;
  qx: number; qy: number; qz: number; qw: number;
  gx: number; gy: number; gz: number;
  ax: number; ay: number; az: number;
}

// ---------------- Server -> Browser (WebSocket) ----------------
// Frame binario campioni:
//   u8 kind=1, u8 player, u16 buttons, u8 count, u8[3] pad, then count * (f64 tMs, f32 x10) = 48 byte
export const WS_SAMPLES = 1;
export const WS_SAMPLE_SIZE = 48;
export const WS_HEADER = 8;

export function encodeWsSamples(player: number, buttons: number, samples: Sample[]): ArrayBuffer {
  const buf = new ArrayBuffer(WS_HEADER + samples.length * WS_SAMPLE_SIZE);
  const dv = new DataView(buf);
  dv.setUint8(0, WS_SAMPLES);
  dv.setUint8(1, player);
  dv.setUint16(2, buttons, true);
  dv.setUint8(4, samples.length);
  let o = WS_HEADER;
  for (const s of samples) {
    dv.setFloat64(o, s.t, true);
    dv.setFloat32(o + 8, s.qx, true); dv.setFloat32(o + 12, s.qy, true);
    dv.setFloat32(o + 16, s.qz, true); dv.setFloat32(o + 20, s.qw, true);
    dv.setFloat32(o + 24, s.gx, true); dv.setFloat32(o + 28, s.gy, true); dv.setFloat32(o + 32, s.gz, true);
    dv.setFloat32(o + 36, s.ax, true); dv.setFloat32(o + 40, s.ay, true); dv.setFloat32(o + 44, s.az, true);
    o += WS_SAMPLE_SIZE;
  }
  return buf;
}

export function decodeWsSamples(buf: ArrayBuffer): { player: number; buttons: number; samples: Sample[] } | null {
  const dv = new DataView(buf);
  if (buf.byteLength < WS_HEADER || dv.getUint8(0) !== WS_SAMPLES) return null;
  const player = dv.getUint8(1);
  const buttons = dv.getUint16(2, true);
  const count = dv.getUint8(4);
  if (buf.byteLength < WS_HEADER + count * WS_SAMPLE_SIZE) return null;
  const samples: Sample[] = [];
  let o = WS_HEADER;
  for (let i = 0; i < count; i++) {
    samples.push({
      t: dv.getFloat64(o, true),
      qx: dv.getFloat32(o + 8, true), qy: dv.getFloat32(o + 12, true),
      qz: dv.getFloat32(o + 16, true), qw: dv.getFloat32(o + 20, true),
      gx: dv.getFloat32(o + 24, true), gy: dv.getFloat32(o + 28, true), gz: dv.getFloat32(o + 32, true),
      ax: dv.getFloat32(o + 36, true), ay: dv.getFloat32(o + 40, true), az: dv.getFloat32(o + 44, true),
    });
    o += WS_SAMPLE_SIZE;
  }
  return { player, buttons, samples };
}

/** Messaggi JSON server -> browser */
export interface ControllerInfo {
  player: number;
  id: number;
  name: string;
  address: string;
  connected: boolean;
  gyroMaxRange: number;
  rateHz: number;
  rttMs: number;
  lossPct: number;
  /** latenza stimata telefono->server (ms), via sincronizzazione clock */
  latencyMs: number;
  /** capacità dell'app (CAP_*) e sua versione (versionCode, 0 = app vecchia) */
  caps: number;
  appVersion: number;
}
export type ServerMsg =
  | { t: 'controllers'; list: ControllerInfo[] }
  | { t: 'hello'; serverTime: number; lanUrls: string[]; apkAvailable: boolean };

/** Messaggi JSON browser -> server */
export type ClientMsg =
  | { t: 'rumble'; player: number; ms: number; amp: number }
  | { t: 'fx'; player: number; fx: RumbleFx; intensity: number }
  | { t: 'text'; player: number; text: string };
