// Modello logico di una buca: tipo di superficie, altezza del terreno, alberi, vento.
// Nessuna dipendenza da three.js: usato sia dal rendering che dalla fisica (e dai test).
// Mondo: x = destra, y = su, z = verso il tee (la buca si sviluppa verso -z). d = -z, u = x.
import type { HoleDef, Hazard } from './holes.ts';
import { clamp, fbm, lerp, mulberry32, smoothstep } from './noise.ts';

export const S_OB = 0, S_DEEP = 1, S_ROUGH = 2, S_FAIRWAY = 3, S_FRINGE = 4, S_GREEN = 5, S_BUNKER = 6, S_WATER = 7, S_TEE = 8;
export const SURFACE_NAMES = ['Fuori limite', 'Rough alto', 'Rough', 'Fairway', 'Avant-green', 'Green', 'Bunker', 'Acqua', 'Tee'];

export interface Tree { x: number; z: number; y: number; height: number; r: number; kind: number }
interface HazardRT extends Hazard { u: number; level: number; phase: number }

export class Course {
  readonly def: HoleDef;
  readonly index: number;
  readonly dMin = -30;
  readonly dMax: number;
  readonly xMin: number;
  readonly xMax: number;
  readonly pin: { x: number; z: number };
  readonly tee = { x: 0, z: 0 };
  readonly green: { x: number; z: number };
  readonly wind: { x: number; z: number };
  trees: Tree[] = [];
  private ct: Float32Array; // u della linea centrale per d intero da dMin
  private bunkers: HazardRT[];
  private water: HazardRT[];
  private greenBase: number;
  private teeBase: number;

  constructor(def: HoleDef, index: number) {
    this.def = def;
    this.index = index;
    this.dMax = def.length + 55;
    // tabella linea centrale (Bezier quadratica tee -> controllo -> green)
    const n = Math.ceil(this.dMax - this.dMin) + 2;
    this.ct = new Float32Array(n);
    const L = def.length, p1d = L * 0.55;
    const pts: [number, number][] = [];
    for (let i = 0; i <= 2000; i++) {
      const t = i / 2000, a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t;
      pts.push([b * def.dogleg + c * def.greenOffset, b * p1d + c * L]);
    }
    let j = 0;
    for (let i = 0; i < n; i++) {
      const d = this.dMin + i;
      if (d <= 0) { this.ct[i] = 0; continue; }
      if (d >= L) { this.ct[i] = def.greenOffset; continue; }
      while (j < pts.length - 2 && pts[j + 1][1] < d) j++;
      const [u0, d0] = pts[j], [u1, d1] = pts[j + 1];
      this.ct[i] = lerp(u0, u1, (d - d0) / Math.max(1e-6, d1 - d0));
    }
    let lo = 0, hi = 0;
    for (const u of this.ct) { lo = Math.min(lo, u); hi = Math.max(hi, u); }
    const margin = def.fairwayWidth / 2 + 62;
    this.xMin = Math.floor(lo - margin);
    this.xMax = Math.ceil(hi + margin);

    this.green = { x: def.greenOffset, z: -L };
    this.pin = { x: def.greenOffset + def.green.pinU, z: -(L + def.green.pinD) };
    const rng = mulberry32(def.seed * 7 + 3);
    const ws = rng() * 6, wa = rng() * Math.PI * 2;
    this.wind = { x: Math.cos(wa) * ws, z: Math.sin(wa) * ws };

    const mk = (h: Hazard, isWater: boolean): HazardRT => ({
      ...h, u: this.uc(h.d) + h.off, level: 0, phase: rng() * 10,
    });
    this.bunkers = def.bunkers.map((b) => mk(b, false));
    this.water = def.water.map((w) => mk(w, true));
    this.greenBase = this.baseHeight(this.green.x, this.green.z) + 0.3;
    this.teeBase = this.baseHeight(0, 0) + 0.25;
    for (const w of this.water) w.level = this.baseHeight(w.u, -w.d) - 0.6;
    this.placeTrees();
  }

  /** u della linea centrale a distanza d */
  uc(d: number): number {
    const f = d - this.dMin;
    if (f <= 0) return this.ct[0];
    const i = Math.floor(f);
    if (i >= this.ct.length - 1) return this.ct[this.ct.length - 1];
    return lerp(this.ct[i], this.ct[i + 1], f - i);
  }

  /** semi-larghezza del fairway a distanza d (0 se non c'è fairway) */
  fairwayHalf(d: number): number {
    const def = this.def;
    const end = def.length;
    if (d < def.fairwayStart - 12 || d > end) return 0;
    let hw = (def.fairwayWidth / 2) * (1 + 0.14 * Math.sin(d / 37 + def.seed) + 0.06 * Math.sin(d / 13 + def.seed * 2));
    hw *= Math.sqrt(clamp((d - (def.fairwayStart - 12)) / 22, 0, 1));
    // si stringe verso il green (che ha il suo avant-green)
    hw *= lerp(1, 0.55, smoothstep(end - 60, end, d));
    return hw;
  }

  private ellipseQ(h: { u: number; d: number; rx: number; rz: number; phase: number }, x: number, d: number): number {
    const du = (x - h.u) / h.rx, dd = (d - h.d) / h.rz;
    const q = Math.sqrt(du * du + dd * dd);
    if (q > 1.6) return q;
    const th = Math.atan2(dd, du);
    return q / (1 + 0.12 * Math.sin(3 * th + h.phase) + 0.06 * Math.sin(5 * th + h.phase * 2));
  }

  private greenQ(x: number, d: number): number {
    const g = this.def.green;
    return this.ellipseQ({ u: this.green.x, d: this.def.length, rx: g.rx, rz: g.rz, phase: this.def.seed }, x, d);
  }

  surfaceAt(x: number, z: number): number {
    const d = -z;
    if (d < this.dMin + 5 || d > this.dMax - 5 || x < this.xMin + 4 || x > this.xMax - 4) return S_OB;
    for (const w of this.water) if (this.ellipseQ(w, x, d) < 1) return S_WATER;
    for (const b of this.bunkers) if (this.ellipseQ(b, x, d) < 1) return S_BUNKER;
    const gq = this.greenQ(x, d);
    if (gq < 1) return S_GREEN;
    const gr = (this.def.green.rx + this.def.green.rz) / 2;
    if (gq < 1 + 2.5 / gr) return S_FRINGE;
    if (Math.abs(x) < 4.5 && d > -5 && d < 5) return S_TEE;
    const off = Math.abs(x - this.uc(d));
    const hw = this.fairwayHalf(d);
    if (hw > 0 && off < hw) return S_FAIRWAY;
    const roughW = Math.max(hw, this.def.fairwayWidth * 0.35) + 12;
    if (off < roughW || gq < 1.9 || (d < 12 && Math.abs(x) < 14)) return S_ROUGH;
    if (off > roughW + 44) return S_OB;
    return S_DEEP;
  }

  private baseHeight(x: number, z: number): number {
    const k = this.def.hilliness;
    return k * (fbm(x / 120, z / 120, this.def.seed) * 7 + fbm(x / 33, z / 33, this.def.seed + 5, 2) * 0.7);
  }

  height(x: number, z: number): number {
    const d = -z;
    let h = this.baseHeight(x, z);
    // tee rialzato e piatto
    const td = Math.hypot(x, z);
    h = lerp(this.teeBase, h, smoothstep(5, 12, td));
    // green: piano inclinato
    const gq = this.greenQ(x, d);
    if (gq < 2.2) {
      const g = this.def.green;
      const hg = this.greenBase + g.slopeX * (x - this.green.x) + g.slopeZ * (d - this.def.length);
      h = lerp(hg, h, smoothstep(1.1, 2.1, gq));
    }
    for (const b of this.bunkers) {
      const q = this.ellipseQ(b, x, d);
      if (q < 1.3) h -= 0.55 * smoothstep(1.05, 0.55, q) - 0.12 * smoothstep(1.3, 1.05, q) * smoothstep(0.9, 1.05, q);
    }
    for (const w of this.water) {
      const q = this.ellipseQ(w, x, d);
      if (q < 1.5) h = lerp(h, Math.min(h, w.level - 1.0), smoothstep(1.4, 0.85, q));
    }
    return h;
  }

  normal(x: number, z: number): [number, number, number] {
    const e = 0.3;
    const dx = (this.height(x + e, z) - this.height(x - e, z)) / (2 * e);
    const dz = (this.height(x, z + e) - this.height(x, z - e)) / (2 * e);
    const l = Math.hypot(dx, 1, dz);
    return [-dx / l, 1 / l, -dz / l];
  }

  /** livello dell'acqua se (x,z) è in uno specchio d'acqua */
  waterLevelAt(x: number, z: number): number | null {
    for (const w of this.water) if (this.ellipseQ(w, x, -z) < 1) return w.level;
    return null;
  }

  waterBodies() { return this.water.map((w) => ({ x: w.u, z: -w.d, rx: w.rx, rz: w.rz, level: w.level })); }

  distToPin(x: number, z: number) { return Math.hypot(x - this.pin.x, z - this.pin.z); }

  private placeTrees() {
    const rng = mulberry32(this.def.seed * 131 + 9);
    const out: Tree[] = [];
    for (let i = 0; i < 1400 && out.length < 520; i++) {
      const d = this.dMin + rng() * (this.dMax - this.dMin);
      const side = rng() < 0.5 ? -1 : 1;
      const hw = Math.max(this.fairwayHalf(d), this.def.fairwayWidth * 0.35) + 12;
      const x = this.uc(d) + side * (hw + 3 + Math.pow(rng(), 0.7) * 55);
      const z = -d;
      const s = this.surfaceAt(x, z);
      if (s !== S_DEEP && s !== S_OB) continue;
      if (Math.hypot(x - this.green.x, z - this.green.z) < 30) continue;
      if (out.some((t) => Math.abs(t.x - x) < 4 && Math.abs(t.z - z) < 4)) continue;
      out.push({ x, z, y: this.height(x, z), height: 7 + rng() * 8, r: 2 + rng() * 2.2, kind: rng() < 0.65 ? 0 : 1 });
    }
    this.trees = out;
  }
}
