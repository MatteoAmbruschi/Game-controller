// Quaternioni minimali (x, y, z, w) senza dipendenze, per il rilevatore di swing (testabile in Node).
export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export const qIdentity = (): Quat => [0, 0, 0, 1];

export function qMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function qNormalize(q: Quat): Quat {
  const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

export function qConj(q: Quat): Quat { return [-q[0], -q[1], -q[2], q[3]]; }

/** Ruota il vettore v con q. */
export function qRotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [
    v[0] + w * tx + (y * tz - z * ty),
    v[1] + w * ty + (z * tx - x * tz),
    v[2] + w * tz + (x * ty - y * tx),
  ];
}

/** Integra una velocità angolare in frame corpo (rad/s) per dt secondi: q <- q ⊗ exp(ω dt / 2). */
export function qIntegrateBody(q: Quat, w: Vec3, dt: number): Quat {
  const ang = Math.hypot(w[0], w[1], w[2]) * dt;
  if (ang < 1e-9) return q;
  const s = Math.sin(ang / 2) / (ang / dt);
  const d: Quat = [w[0] * s, w[1] * s, w[2] * s, Math.cos(ang / 2)];
  return qNormalize(qMul(q, d));
}

/** Angolo totale di rotazione (0..2π, non canonicalizzato). */
export function qAngle(q: Quat): number {
  return 2 * Math.atan2(Math.hypot(q[0], q[1], q[2]), q[3]);
}

/** Asse di rotazione (unitario) o null se rotazione trascurabile. */
export function qAxis(q: Quat): Vec3 | null {
  const n = Math.hypot(q[0], q[1], q[2]);
  if (n < 1e-6) return null;
  const s = q[3] < 0 ? -1 : 1; // asse coerente con angolo <= π
  return [(q[0] / n) * s, (q[1] / n) * s, (q[2] / n) * s];
}

/** Angolo con segno della componente "twist" di q attorno all'asse unitario a (swing-twist). */
export function qTwistAngle(q: Quat, a: Vec3): number {
  const p = q[0] * a[0] + q[1] * a[1] + q[2] * a[2];
  let ang = 2 * Math.atan2(p, q[3]);
  if (ang > Math.PI) ang -= 2 * Math.PI;
  if (ang < -Math.PI) ang += 2 * Math.PI;
  return ang;
}

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a: Vec3): Vec3 => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** Accelerometro ideale a riposo (m/s², convenzione Android: +g verso l'alto) per un orientamento dispositivo->mondo. */
export function gravityAccel(q: Quat): Vec3 { return scale(qRotate(qConj(q), [0, 0, 1]), 9.81); }

/** Quaternione minimo che porta il vettore unitario a sul vettore unitario b. */
export function qFromTo(a: Vec3, b: Vec3): Quat {
  const c = cross(a, b), d = dot(a, b);
  if (d < -0.999999) {
    const ax = Math.abs(a[0]) < 0.9 ? norm(cross(a, [1, 0, 0])) : norm(cross(a, [0, 1, 0]));
    return [ax[0], ax[1], ax[2], 0];
  }
  return qNormalize([c[0], c[1], c[2], 1 + d]);
}

/** Autovettore del minimo autovalore di una matrice 3x3 simmetrica (metodo di Jacobi). */
export function minEigenvector(M: number[][]): Vec3 {
  const A = M.map((r) => [...r]);
  const V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let it = 0; it < 32; it++) {
    let p = 0, q = 1;
    if (Math.abs(A[0][2]) > Math.abs(A[p][q])) { p = 0; q = 2; }
    if (Math.abs(A[1][2]) > Math.abs(A[p][q])) { p = 1; q = 2; }
    if (Math.abs(A[p][q]) < 1e-12) break;
    const th = 0.5 * Math.atan2(2 * A[p][q], A[q][q] - A[p][p]);
    const c = Math.cos(th), s = Math.sin(th);
    for (let k = 0; k < 3; k++) { const a = A[k][p], b = A[k][q]; A[k][p] = c * a - s * b; A[k][q] = s * a + c * b; }
    for (let k = 0; k < 3; k++) { const a = A[p][k], b = A[q][k]; A[p][k] = c * a - s * b; A[q][k] = s * a + c * b; }
    for (let k = 0; k < 3; k++) { const a = V[k][p], b = V[k][q]; V[k][p] = c * a - s * b; V[k][q] = s * a + c * b; }
  }
  let m = 0;
  for (let i = 1; i < 3; i++) if (A[i][i] < A[m][m]) m = i;
  return [V[0][m], V[1][m], V[2][m]];
}
