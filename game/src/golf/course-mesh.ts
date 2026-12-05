// Rendering della buca: terreno con texture procedurale (righe di taglio dell'erba),
// acqua, alberi instanziati, bandiera, tee.
import * as THREE from 'three';
import {
  type Course, S_BUNKER, S_DEEP, S_FAIRWAY, S_FRINGE, S_GREEN, S_OB, S_ROUGH, S_TEE, S_WATER,
} from './course.ts';
import type { Quality } from '../quality.ts';

const COLORS: Record<number, [number, number, number]> = {
  [S_OB]: [56, 88, 42], [S_DEEP]: [62, 106, 44], [S_ROUGH]: [80, 134, 52], [S_FAIRWAY]: [104, 168, 62],
  [S_FRINGE]: [98, 164, 66], [S_GREEN]: [112, 188, 78], [S_BUNKER]: [228, 210, 162], [S_WATER]: [44, 84, 104],
  [S_TEE]: [108, 176, 68],
};

export class CourseMesh {
  group = new THREE.Group();
  texCanvas: HTMLCanvasElement;
  private flag: THREE.Mesh;
  private flagBase: Float32Array;
  private water: THREE.Mesh[] = [];
  private course: Course;

  constructor(course: Course, q: Quality) {
    this.course = course;
    const zMin = -course.dMax, zMax = -course.dMin;
    const W = course.xMax - course.xMin, Hm = zMax - zMin;

    // ---------- texture
    let ppm = q.texPxPerM;
    const maxSide = 4096;
    if (Hm * ppm > maxSide) ppm = maxSide / Hm;
    if (W * ppm > maxSide) ppm = Math.min(ppm, maxSide / W);
    const tw = Math.round(W * ppm), th = Math.round(Hm * ppm);
    const cv = document.createElement('canvas');
    cv.width = tw; cv.height = th;
    const g = cv.getContext('2d')!;
    const img = g.createImageData(tw, th);
    const px = img.data;
    for (let r = 0; r < th; r++) {
      const z = zMax - ((r + 0.5) / th) * Hm;
      const d = -z;
      for (let c = 0; c < tw; c++) {
        const x = course.xMin + ((c + 0.5) / tw) * W;
        const s = course.surfaceAt(x, z);
        const base = COLORS[s];
        let k = 1;
        if (s === S_FAIRWAY || s === S_TEE) k = Math.floor(d / 9) % 2 ? 1.06 : 0.95;
        else if (s === S_GREEN) k = Math.floor((d + x) / 3.2) % 2 ? 1.05 : 0.96;
        else if (s === S_FRINGE) k = 0.97;
        const n = (((c * 73856093) ^ (r * 19349663)) >>> 0) % 1000 / 1000 - 0.5;
        const nv = s === S_BUNKER ? n * 0.06 : s === S_ROUGH || s === S_DEEP || s === S_OB ? n * 0.16 : n * 0.05;
        const o = (r * tw + c) * 4;
        px[o] = Math.min(255, base[0] * (k + nv));
        px[o + 1] = Math.min(255, base[1] * (k + nv));
        px[o + 2] = Math.min(255, base[2] * (k + nv));
        px[o + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    this.texCanvas = cv;
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;

    // ---------- terreno
    const nx = Math.ceil(W / q.cell), nz = Math.ceil(Hm / q.cell);
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array((nx + 1) * (nz + 1) * 3);
    const uv = new Float32Array((nx + 1) * (nz + 1) * 2);
    let i = 0, j = 0;
    for (let iz = 0; iz <= nz; iz++) {
      const z = zMin + (iz / nz) * Hm;
      for (let ix = 0; ix <= nx; ix++) {
        const x = course.xMin + (ix / nx) * W;
        pos[i++] = x; pos[i++] = course.height(x, z); pos[i++] = z;
        uv[j++] = ix / nx; uv[j++] = iz / nz;
      }
    }
    const idx: number[] = [];
    for (let iz = 0; iz < nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const a = iz * (nx + 1) + ix, b = a + 1, c2 = a + nx + 1, d2 = c2 + 1;
        idx.push(a, c2, b, b, c2, d2);
      }
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const terrain = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ map: tex }));
    terrain.receiveShadow = q.shadows;
    this.group.add(terrain);

    // terreno lontano oltre i bordi
    const far = new THREE.Mesh(
      new THREE.PlaneGeometry(6000, 6000).rotateX(-Math.PI / 2),
      new THREE.MeshLambertMaterial({ color: new THREE.Color().setRGB(56 / 255, 88 / 255, 42 / 255, THREE.SRGBColorSpace) }),
    );
    far.position.set((course.xMin + course.xMax) / 2, -6, (zMin + zMax) / 2);
    this.group.add(far);

    // ---------- acqua
    for (const w of course.waterBodies()) {
      const m = new THREE.Mesh(
        new THREE.CircleGeometry(1, 48).rotateX(-Math.PI / 2),
        new THREE.MeshPhongMaterial({ color: 0x2f7fa8, shininess: 90, specular: 0x99ccee, transparent: true, opacity: 0.88 }),
      );
      m.scale.set(w.rx * 1.25, 1, w.rz * 1.25);
      m.position.set(w.x, w.level, w.z);
      this.water.push(m);
      this.group.add(m);
    }

    // ---------- alberi
    const trees = course.trees.filter((_, k) => (k * 0.618) % 1 < q.treeFraction);
    const trunkGeo = new THREE.CylinderGeometry(0.18, 0.28, 1, 6).translate(0, 0.5, 0);
    const pineGeo = new THREE.ConeGeometry(1, 1, 7).translate(0, 0.5, 0);
    const roundGeo = new THREE.IcosahedronGeometry(1, 0);
    const trunkMat = new THREE.MeshLambertMaterial({ color: 0x6b4a2f, flatShading: true });
    const pineMat = new THREE.MeshLambertMaterial({ color: 0x2f6b35, flatShading: true });
    const roundMat = new THREE.MeshLambertMaterial({ color: 0x4f8a3a, flatShading: true });
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, trees.length);
    const pines = new THREE.InstancedMesh(pineGeo, pineMat, trees.length);
    const rounds = new THREE.InstancedMesh(roundGeo, roundMat, trees.length);
    let np = 0, nr = 0;
    const mtx = new THREE.Matrix4(), quat = new THREE.Quaternion(), scl = new THREE.Vector3(), p3 = new THREE.Vector3();
    trees.forEach((t, k) => {
      quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), k * 2.4);
      const trunkH = t.kind === 0 ? t.height * 0.3 : t.height * 0.45;
      mtx.compose(p3.set(t.x, t.y - 0.2, t.z), quat, scl.set(1, trunkH, 1));
      trunks.setMatrixAt(k, mtx);
      if (t.kind === 0) {
        mtx.compose(p3.set(t.x, t.y + trunkH * 0.6, t.z), quat, scl.set(t.r, t.height - trunkH * 0.6, t.r));
        pines.setMatrixAt(np++, mtx);
      } else {
        const cr = t.r * 1.1;
        mtx.compose(p3.set(t.x, t.y + t.height - cr, t.z), quat, scl.set(cr, cr * 1.05, cr));
        rounds.setMatrixAt(nr++, mtx);
      }
    });
    pines.count = np; rounds.count = nr;
    for (const m of [trunks, pines, rounds]) { m.castShadow = q.shadows; this.group.add(m); }

    // ---------- tee
    const teeMat = new THREE.MeshLambertMaterial({ color: 0xd8342b });
    for (const sx of [-3, 3]) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), teeMat);
      m.position.set(sx, course.height(sx, 1) + 0.08, 1);
      this.group.add(m);
    }

    // ---------- buca e bandiera
    const pin = course.pin;
    const ph = course.height(pin.x, pin.z);
    const n = course.normal(pin.x, pin.z);
    const cup = new THREE.Mesh(new THREE.CircleGeometry(0.075, 24), new THREE.MeshBasicMaterial({ color: 0x111111 }));
    cup.position.set(pin.x, ph + 0.012, pin.z);
    cup.lookAt(pin.x + n[0], ph + 0.012 + n[1], pin.z + n[2]);
    this.group.add(cup);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 2.3, 6), new THREE.MeshLambertMaterial({ color: 0xf4f4f4 }));
    pole.position.set(pin.x, ph + 1.15, pin.z);
    pole.castShadow = q.shadows;
    this.group.add(pole);
    const fgeo = new THREE.PlaneGeometry(0.75, 0.5, 10, 1).translate(0.375, 0, 0);
    this.flagBase = (fgeo.attributes.position.array as Float32Array).slice();
    this.flag = new THREE.Mesh(fgeo, new THREE.MeshLambertMaterial({ color: 0xe8312a, side: THREE.DoubleSide }));
    this.flag.position.set(pin.x, ph + 2.05, pin.z);
    this.flag.castShadow = q.shadows;
    this.group.add(this.flag);
    // indicatore sempre visibile sopra la bandiera
    const sc = document.createElement('canvas');
    sc.width = sc.height = 64;
    const sg = sc.getContext('2d')!;
    sg.fillStyle = 'rgba(232,49,42,0.95)'; sg.beginPath(); sg.moveTo(32, 60); sg.lineTo(12, 22); sg.lineTo(52, 22); sg.fill();
    sg.fillStyle = '#fff'; sg.beginPath(); sg.arc(32, 22, 14, 0, Math.PI * 2); sg.fill();
    sg.fillStyle = '#e8312a'; sg.beginPath(); sg.arc(32, 22, 7, 0, Math.PI * 2); sg.fill();
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(sc), sizeAttenuation: false, depthTest: false }));
    sprite.scale.set(0.035, 0.035, 1);
    sprite.position.set(pin.x, ph + 3.2, pin.z);
    sprite.renderOrder = 10;
    this.group.add(sprite);
  }

  update(t: number) {
    const w = this.course.wind;
    const ws = Math.hypot(w.x, w.z);
    // la bandiera punta sottovento
    this.flag.rotation.y = Math.atan2(-w.z, w.x);
    const pos = this.flag.geometry.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const amp = 0.04 + ws * 0.015;
    for (let i = 0; i < arr.length; i += 3) {
      const x = this.flagBase[i];
      arr[i + 2] = Math.sin(t * (4 + ws) - x * 7) * amp * (x / 0.75);
    }
    pos.needsUpdate = true;
    for (const m of this.water) (m.material as THREE.MeshPhongMaterial).opacity = 0.86 + Math.sin(t * 0.8) * 0.03;
  }

  dispose() {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else if (mat) { (mat as THREE.MeshBasicMaterial).map?.dispose(); mat.dispose(); }
    });
  }
}
