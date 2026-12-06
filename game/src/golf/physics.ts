// Fisica della palla a passo fisso (240 Hz): gravità, resistenza aerodinamica, effetto Magnus,
// vento, rimbalzi e rotolamento con attrito per superficie, buca, acqua, fuori limite, alberi.
import {
  type Course, S_BUNKER, S_DEEP, S_FAIRWAY, S_FRINGE, S_GREEN, S_OB, S_ROUGH, S_TEE, S_WATER,
} from './course.ts';

export const DT = 1 / 240;
const G = 9.81;
const R = 0.02135;
const M = 0.04593;
const AREA = Math.PI * R * R;
const RHO = 1.2;
const CD = 0.24;
// Buca ingrandita (reale 5,4 cm) per bilanciare la palla disegnata più grande e leggerla da lontano.
export const HOLE_R = 0.1;

// per superficie: restituzione normale, attrito al rimbalzo, decelerazione di rotolamento (m/s^2 / g)
const SURF: Record<number, { e: number; fb: number; roll: number }> = {
  [S_OB]: { e: 0.3, fb: 0.5, roll: 0.25 },
  [S_DEEP]: { e: 0.15, fb: 0.75, roll: 0.45 },
  [S_ROUGH]: { e: 0.22, fb: 0.55, roll: 0.22 },
  [S_FAIRWAY]: { e: 0.38, fb: 0.3, roll: 0.1 },
  [S_FRINGE]: { e: 0.3, fb: 0.35, roll: 0.09 },
  [S_GREEN]: { e: 0.25, fb: 0.38, roll: 0.068 },
  [S_BUNKER]: { e: 0.04, fb: 0.9, roll: 0.8 },
  [S_WATER]: { e: 0, fb: 1, roll: 1 },
  [S_TEE]: { e: 0.35, fb: 0.35, roll: 0.12 },
};

export type BallState = 'flight' | 'roll' | 'stopped' | 'holed' | 'water' | 'ob';

export interface LaunchParams {
  speed: number; // m/s
  yaw: number; // rad, 0 = -z, + = destra
  launchDeg: number;
  backspinRpm: number;
  /** inclinazione dell'asse di spin (rad): + = curva a sinistra */
  spinTilt: number;
}

export class BallSim {
  course: Course;
  pos = { x: 0, y: 0, z: 0 };
  vel = { x: 0, y: 0, z: 0 };
  spin = { x: 0, y: 0, z: 0 }; // rad/s
  state: BallState = 'stopped';
  time = 0;
  /** punti campionati della traiettoria (per scia e drop dall'acqua) */
  path: { x: number; y: number; z: number; s: number }[] = [];
  firstLand: { x: number; z: number } | null = null;
  maxHeight = 0;
  private treeHit = new Set<number>();
  private stillTime = 0;
  /** già deviata dal bordo in questo passaggio sulla buca: niente seconda frenata finché non ne esce */
  private lipped = false;
  onBounce?: (speed: number, surface: number) => void;
  onTree?: () => void;
  onLip?: () => void;

  constructor(course: Course) { this.course = course; }

  place(x: number, z: number) {
    this.pos = { x, y: this.course.height(x, z) + R, z };
    this.vel = { x: 0, y: 0, z: 0 };
    this.spin = { x: 0, y: 0, z: 0 };
    this.state = 'stopped';
  }

  launch(p: LaunchParams) {
    const la = (p.launchDeg * Math.PI) / 180;
    const dx = Math.sin(p.yaw), dz = -Math.cos(p.yaw);
    this.vel = { x: dx * Math.cos(la) * p.speed, y: Math.sin(la) * p.speed, z: dz * Math.cos(la) * p.speed };
    // asse del backspin: dir × su  (dà portanza verso l'alto); inclinato verso l'alto = curva a sinistra
    const w = (p.backspinRpm * 2 * Math.PI) / 60;
    const ax = { x: -dz, y: 0, z: dx }; // (dx,0,dz) × (0,1,0) = (-dz, 0, dx)
    const c = Math.cos(p.spinTilt), s = Math.sin(p.spinTilt);
    this.spin = { x: ax.x * c * w, y: s * w, z: ax.z * c * w };
    this.state = p.launchDeg > 0.5 ? 'flight' : 'roll';
    this.time = 0;
    this.path = [{ ...this.pos, s: this.course.surfaceAt(this.pos.x, this.pos.z) }];
    this.firstLand = null;
    this.maxHeight = this.pos.y;
    this.treeHit.clear();
    this.stillTime = 0;
    this.lipped = false;
  }

  get moving() { return this.state === 'flight' || this.state === 'roll'; }

  step() {
    if (!this.moving) return;
    const c = this.course;
    const p = this.pos, v = this.vel;
    this.time += DT;

    if (this.state === 'flight') {
      const rx = v.x - c.wind.x, ry = v.y, rz = v.z - c.wind.z;
      const sp = Math.hypot(rx, ry, rz) || 1e-6;
      const k = (0.5 * RHO * AREA) / M;
      // drag
      let ax = -k * CD * sp * rx, ay = -k * CD * sp * ry - G, az = -k * CD * sp * rz;
      // Magnus: Cl dipende dal parametro di spin S = r|ω|/|v|
      const wm = Math.hypot(this.spin.x, this.spin.y, this.spin.z);
      if (wm > 1) {
        const S = (R * wm) / sp;
        const cl = Math.min(0.32, 0.54 * Math.pow(S, 0.4));
        // direzione (ω̂ × v̂)
        const wx = this.spin.x / wm, wy = this.spin.y / wm, wz = this.spin.z / wm;
        const cx = wy * rz - wz * ry, cy = wz * rx - wx * rz, cz = wx * ry - wy * rx;
        const f = (k * cl * sp * sp) / sp; // cross ha modulo ~sp
        ax += f * cx; ay += f * cy; az += f * cz;
      }
      v.x += ax * DT; v.y += ay * DT; v.z += az * DT;
      p.x += v.x * DT; p.y += v.y * DT; p.z += v.z * DT;
      const decay = Math.exp(-DT / 18);
      this.spin.x *= decay; this.spin.y *= decay; this.spin.z *= decay;
      if (p.y > this.maxHeight) this.maxHeight = p.y;

      // alberi
      for (let i = 0; i < c.trees.length; i++) {
        const t = c.trees[i];
        if (this.treeHit.has(i)) continue;
        const dx = p.x - t.x, dz = p.z - t.z;
        if (dx * dx + dz * dz > (t.r + 0.5) ** 2) continue;
        const rel = (p.y - t.y) / t.height;
        if (rel < 0 || rel > 1) continue;
        const rAt = rel < 0.3 ? 0.35 : t.r * (1 - (rel - 0.3) / 0.7) * (t.kind === 0 ? 1 : 1.1);
        if (dx * dx + dz * dz < rAt * rAt) {
          this.treeHit.add(i);
          const keep = 0.25 + 0.2 * Math.random();
          v.x = v.x * keep * (Math.random() - 0.3); v.z = v.z * keep * (Math.random() - 0.3); v.y *= 0.2;
          this.spin.x *= 0.2; this.spin.y *= 0.2; this.spin.z *= 0.2;
          this.onTree?.();
        }
      }

      const h = c.height(p.x, p.z);
      if (p.y - R <= h) {
        const s = c.surfaceAt(p.x, p.z);
        if (!this.firstLand) this.firstLand = { x: p.x, z: p.z };
        if (s === S_WATER) { this.finish('water'); return; }
        if (this.checkHole(true)) return;
        this.bounce(s, h);
      }
    } else {
      this.roll();
    }

    if (this.path.length === 0 || this.time - (this.path.length - 1) / 30 >= 1 / 30) {
      this.path.push({ x: p.x, y: p.y, z: p.z, s: c.surfaceAt(p.x, p.z) });
    }
    if (this.time > 40) this.stopAt();
  }

  private bounce(s: number, h: number) {
    const n = this.course.normal(this.pos.x, this.pos.z);
    const v = this.vel;
    const vn = v.x * n[0] + v.y * n[1] + v.z * n[2];
    const sf = SURF[s] ?? SURF[S_ROUGH];
    this.pos.y = h + R;
    if (vn >= 0) return;
    const tx = v.x - vn * n[0], ty = v.y - vn * n[1], tz = v.z - vn * n[2];
    const tSpeed = Math.hypot(tx, ty, tz);
    // il backspin "frena" la palla al contatto (più sul green)
    const backRpm = (Math.hypot(this.spin.x, this.spin.z) * 60) / (2 * Math.PI);
    const grip = s === S_GREEN || s === S_FRINGE ? 1 : s === S_FAIRWAY ? 0.6 : 0.3;
    let keep = 1 - sf.fb - Math.min(0.45, (backRpm / 11000) * grip * Math.min(1, -vn / 12));
    keep = Math.max(-0.08, keep);
    const en = Math.abs(vn) > 1.2 ? sf.e : 0;
    v.x = tx * keep - vn * en * n[0];
    v.y = ty * keep - vn * en * n[1];
    v.z = tz * keep - vn * en * n[2];
    this.spin.x *= 0.45; this.spin.y *= 0.3; this.spin.z *= 0.45;
    this.onBounce?.(Math.abs(vn), s);
    if (Math.abs(vn) * en < 0.6 || s === S_BUNKER) {
      this.state = 'roll';
      if (s === S_BUNKER && tSpeed * Math.abs(keep) < 2) { v.x *= 0.3; v.y *= 0.3; v.z *= 0.3; }
    }
  }

  private roll() {
    const c = this.course;
    const p = this.pos, v = this.vel;
    const s = c.surfaceAt(p.x, p.z);
    if (s === S_WATER) { this.finish('water'); return; }
    const n = c.normal(p.x, p.z);
    const sf = SURF[s] ?? SURF[S_ROUGH];
    // gravità lungo il pendio
    const gx = -G * n[1] * n[0], gz = -G * n[1] * n[2];
    const sp = Math.hypot(v.x, v.z);
    const fr = sf.roll * G * n[1];
    let nvx = v.x + gx * DT, nvz = v.z + gz * DT;
    const nsp = Math.hypot(nvx, nvz);
    if (nsp > 1e-6) {
      const dec = Math.min(nsp, fr * DT);
      nvx -= (nvx / nsp) * dec; nvz -= (nvz / nsp) * dec;
    }
    v.x = nvx; v.z = nvz;
    p.x += v.x * DT; p.z += v.z * DT;
    const h = c.height(p.x, p.z);
    v.y = (h + R - p.y) / DT;
    p.y = h + R;

    if (this.checkHole(false)) return;

    const slopeAcc = Math.hypot(gx, gz);
    if (sp < 0.04 && slopeAcc < fr * 1.15) {
      this.stillTime += DT;
      if (this.stillTime > 0.15) this.stopAt();
    } else this.stillTime = 0;
  }

  private checkHole(fromAir: boolean): boolean {
    const c = this.course;
    const dx = this.pos.x - c.pin.x, dz = this.pos.z - c.pin.z;
    const dist = Math.hypot(dx, dz);
    if (dist > HOLE_R + 0.01) { this.lipped = false; return false; }
    if (this.lipped) return false;
    const sp = Math.hypot(this.vel.x, this.vel.z);
    const maxSp = fromAir ? 3.5 : 1.65;
    if (sp < maxSp) {
      this.pos.x = c.pin.x; this.pos.z = c.pin.z; this.pos.y = c.height(c.pin.x, c.pin.z) - 0.05;
      this.finish('holed');
      return true;
    }
    // "lip out": devia e rallenta
    if (!fromAir && dist < HOLE_R) {
      // devia dal lato in cui la palla prende il bordo (deterministico)
      const side = Math.sign(this.vel.x * dz - this.vel.z * dx) || 1;
      const ang = side * (0.35 + 0.5 * (dist / HOLE_R));
      const cs = Math.cos(ang), sn = Math.sin(ang);
      const vx = this.vel.x, vz = this.vel.z;
      this.vel.x = (vx * cs - vz * sn) * 0.7; this.vel.z = (vx * sn + vz * cs) * 0.7;
      this.pos.x += this.vel.x * DT * 4; this.pos.z += this.vel.z * DT * 4;
      this.lipped = true;
      this.onLip?.();
    }
    return false;
  }

  private stopAt() {
    const s = this.course.surfaceAt(this.pos.x, this.pos.z);
    if (s === S_OB) this.finish('ob');
    else if (s === S_WATER) this.finish('water');
    else this.finish('stopped');
  }

  private finish(st: BallState) {
    this.state = st;
    this.vel = { x: 0, y: 0, z: 0 };
    this.path.push({ ...this.pos, s: this.course.surfaceAt(this.pos.x, this.pos.z) });
  }

  /** Simula fino all'arresto (per test e stime). */
  runToEnd(maxSteps = 240 * 60) {
    for (let i = 0; i < maxSteps && this.moving; i++) this.step();
  }

  /** Punto di drop dopo l'acqua: ultimo punto della traiettoria sopra terreno valido, arretrato. */
  waterDrop(): { x: number; z: number } {
    const c = this.course;
    for (let i = this.path.length - 1; i >= 0; i--) {
      const q = this.path[i];
      if (q.s === S_WATER) continue;
      // arretra verso l'origine di 3 m finché non è terreno buono
      for (let k = 0; k < 40; k++) {
        const j = Math.max(0, i - k);
        const r = this.path[j];
        const s = c.surfaceAt(r.x, r.z);
        if (s !== S_WATER && s !== S_OB && c.waterLevelAt(r.x, r.z) === null && k >= 2) return { x: r.x, z: r.z };
      }
      return { x: this.path[0].x, z: this.path[0].z };
    }
    return { x: this.path[0].x, z: this.path[0].z };
  }
}

/** Calcola il carry (punto di primo atterraggio) di un colpo su terreno piatto, senza vento. */
export function estimateCarry(speed: number, launchDeg: number, spinRpm: number): number {
  const flat = {
    height: () => 0, normal: () => [0, 1, 0] as [number, number, number], surfaceAt: () => S_FAIRWAY,
    trees: [], wind: { x: 0, z: 0 }, pin: { x: 1e9, z: 1e9 }, waterLevelAt: () => null,
  } as unknown as Course;
  const b = new BallSim(flat);
  b.place(0, 0);
  b.launch({ speed, yaw: 0, launchDeg, backspinRpm: spinRpm, spinTilt: 0 });
  for (let i = 0; i < 240 * 20 && b.state === 'flight'; i++) b.step();
  return b.firstLand ? Math.hypot(b.firstLand.x, b.firstLand.z) : 0;
}
