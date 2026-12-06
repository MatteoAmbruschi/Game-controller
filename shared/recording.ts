// Formato delle registrazioni di swing reali (cartella recordings/), usato da debug.html e da scripts/replay.ts.
import type { Sample } from './protocol.ts';

export interface Recording {
  version: 1;
  created: string;
  /** 'impatto' | 'annullato' | 'manuale' */
  label: string;
  device: { name: string; gyroMaxRange: number; rateHz: number; appVersion: number };
  /** risultato del rilevatore al momento della registrazione (se c'era) */
  result?: unknown;
  /** campioni compatti: [t, qx, qy, qz, qw, gx, gy, gz, ax, ay, az] */
  samples: number[][];
}

export const packSample = (s: Sample): number[] =>
  [s.t, s.qx, s.qy, s.qz, s.qw, s.gx, s.gy, s.gz, s.ax, s.ay, s.az].map((v) => Math.round(v * 1e5) / 1e5);

export const unpackSample = (a: number[]): Sample => ({
  t: a[0], qx: a[1], qy: a[2], qz: a[3], qw: a[4], gx: a[5], gy: a[6], gz: a[7], ax: a[8], ay: a[9], az: a[10],
});
