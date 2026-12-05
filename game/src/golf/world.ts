// Scena three.js: renderer, cielo, luci, palle, scia, linea di mira, golfista e regia della telecamera.
import * as THREE from 'three';
import type { Course } from './course.ts';
import { CourseMesh } from './course-mesh.ts';
import { Golfer } from './golfer.ts';
import type { Quality } from '../quality.ts';

const BALL_R = 0.02135;
type V3 = { x: number; y: number; z: number };

export class World {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(55, 1, 0.05, 6000);
  sun = new THREE.DirectionalLight(0xfff4e0, 2.4);
  golfer = new Golfer();
  courseMesh: CourseMesh | null = null;
  course: Course | null = null;
  q: Quality;
  private balls = new Map<number, { mesh: THREE.Mesh; marker: THREE.Sprite }>();
  private trail: THREE.Line;
  private trailPos: Float32Array;
  private trailN = 0;
  private aimDots: THREE.Points;
  private aimRing: THREE.Mesh;
  private camPos = new THREE.Vector3(0, 3, 6);
  private camLook = new THREE.Vector3(0, 0, -50);
  private wantPos = new THREE.Vector3(0, 3, 6);
  private wantLook = new THREE.Vector3(0, 0, -50);
  camRate = 4;
  private shadowTarget = new THREE.Vector3();

  constructor(container: HTMLElement, q: Quality) {
    this.q = q;
    this.renderer = new THREE.WebGLRenderer({ antialias: q.antialias, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, q.pixelRatio));
    this.renderer.shadowMap.enabled = q.shadows;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    container.appendChild(this.renderer.domElement);

    // cielo a gradiente
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(4000, 24, 12),
      new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        uniforms: { top: { value: new THREE.Color(0x3f8fe0) }, bottom: { value: new THREE.Color(0xd8ecf8) } },
        vertexShader: 'varying vec3 vp; void main(){ vp = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
        fragmentShader: 'uniform vec3 top; uniform vec3 bottom; varying vec3 vp; void main(){ float h = clamp(vp.y*2.2, 0.0, 1.0); gl_FragColor = vec4(mix(bottom, top, pow(h, 0.7)), 1.0); }',
      }),
    );
    sky.renderOrder = -1;
    this.scene.add(sky);
    this.scene.fog = new THREE.Fog(0xcfe4f2, 300, 1500);

    this.scene.add(new THREE.HemisphereLight(0xcfe8ff, 0x4a6a2a, 1.1));
    this.sun.position.set(-60, 120, 40);
    this.sun.castShadow = q.shadows;
    if (q.shadows) {
      this.sun.shadow.mapSize.set(q.shadowSize, q.shadowSize);
      const c = this.sun.shadow.camera;
      c.left = -30; c.right = 30; c.top = 30; c.bottom = -30; c.near = 1; c.far = 400;
      this.sun.shadow.bias = -0.0005;
    }
    this.scene.add(this.sun, this.sun.target);
    this.scene.add(this.golfer.group);

    // scia
    this.trailPos = new Float32Array(3 * 2000);
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3));
    tg.setDrawRange(0, 0);
    this.trail = new THREE.Line(tg, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }));
    this.trail.frustumCulled = false;
    this.scene.add(this.trail);

    // linea di mira
    const ag = new THREE.BufferGeometry();
    ag.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * 120), 3));
    this.aimDots = new THREE.Points(ag, new THREE.PointsMaterial({ color: 0xffffff, size: 5, sizeAttenuation: false, transparent: true, opacity: 0.85 }));
    this.aimDots.frustumCulled = false;
    this.scene.add(this.aimDots);
    this.aimRing = new THREE.Mesh(
      new THREE.RingGeometry(0.85, 1, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, depthWrite: false }),
    );
    this.scene.add(this.aimRing);

    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  loadCourse(course: Course) {
    if (this.courseMesh) { this.scene.remove(this.courseMesh.group); this.courseMesh.dispose(); }
    this.course = course;
    this.courseMesh = new CourseMesh(course, this.q);
    this.scene.add(this.courseMesh.group);
    this.clearTrail();
  }

  // ---------------------------------------------------------------- palle
  setBall(player: number, color: number, p: V3 | null, showMarker: boolean) {
    let b = this.balls.get(player);
    if (!b) {
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(BALL_R, 16, 12), new THREE.MeshLambertMaterial({ color: 0xffffff, emissive: 0x333333 }));
      mesh.castShadow = true;
      const cv = document.createElement('canvas'); cv.width = cv.height = 32;
      const g = cv.getContext('2d')!;
      g.fillStyle = '#fff'; g.beginPath(); g.arc(16, 16, 15, 0, 7); g.fill();
      g.fillStyle = '#' + color.toString(16).padStart(6, '0'); g.beginPath(); g.arc(16, 16, 11, 0, 7); g.fill();
      const marker = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(cv), sizeAttenuation: false, depthTest: false }));
      marker.scale.set(0.018, 0.018, 1);
      marker.renderOrder = 9;
      this.scene.add(mesh, marker);
      b = { mesh, marker };
      this.balls.set(player, b);
    }
    b.mesh.visible = !!p;
    b.marker.visible = !!p && showMarker;
    if (p) {
      b.mesh.position.set(p.x, p.y, p.z);
      b.marker.position.set(p.x, p.y + 0.6, p.z);
    }
  }

  clearBalls() { for (const b of this.balls.values()) { b.mesh.visible = false; b.marker.visible = false; } }

  // ---------------------------------------------------------------- scia
  clearTrail() { this.trailN = 0; this.trail.geometry.setDrawRange(0, 0); }
  pushTrail(p: V3) {
    if (this.trailN >= 2000) return;
    this.trailPos.set([p.x, p.y, p.z], this.trailN * 3);
    this.trailN++;
    this.trail.geometry.setDrawRange(0, this.trailN);
    (this.trail.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  }

  // ---------------------------------------------------------------- mira
  setAim(ball: V3 | null, yaw: number, length: number, ringAt: number | null) {
    if (!ball || !this.course) { this.aimDots.visible = false; this.aimRing.visible = false; return; }
    const c = this.course;
    const pos = this.aimDots.geometry.attributes.position as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const n = 120, dx = Math.sin(yaw), dz = -Math.cos(yaw);
    const step = Math.max(0.25, length / n);
    let k = 0;
    for (let i = 1; i <= n && i * step <= length; i++) {
      const x = ball.x + dx * i * step, z = ball.z + dz * i * step;
      arr[k++] = x; arr[k++] = c.height(x, z) + 0.06; arr[k++] = z;
    }
    pos.needsUpdate = true;
    this.aimDots.geometry.setDrawRange(0, k / 3);
    this.aimDots.visible = true;
    if (ringAt !== null) {
      const x = ball.x + dx * ringAt, z = ball.z + dz * ringAt;
      const s = Math.max(1.5, ringAt * 0.04);
      this.aimRing.position.set(x, c.height(x, z) + 0.08, z);
      this.aimRing.scale.set(s, 1, s);
      this.aimRing.visible = true;
    } else this.aimRing.visible = false;
  }

  // ---------------------------------------------------------------- telecamera
  private groundClamp(v: THREE.Vector3, min = 1.2) {
    if (!this.course) return;
    const h = this.course.height(v.x, v.z);
    if (v.y < h + min) v.y = h + min;
  }

  camAddress(ball: V3, yaw: number, putter: boolean, snap = false) {
    const dx = Math.sin(yaw), dz = -Math.cos(yaw);
    // vista di tre quarti (dietro e a destra, di fronte al golfista): lo swing si vede bene
    const back = putter ? 3.6 : 5.2, up = putter ? 1.7 : 2.0, ahead = putter ? 6 : 30;
    const side = putter ? 1.2 : 1.7, rx = -dz, rz = dx;
    this.wantPos.set(ball.x - dx * back + rx * side, ball.y + up, ball.z - dz * back + rz * side);
    // guarda leggermente a sinistra della linea di tiro: golfista e bersaglio entrambi in quadro
    this.wantLook.set(ball.x + dx * ahead - rx * 1.2, ball.y + (putter ? -0.3 : 0.9), ball.z + dz * ahead - rz * 1.2);
    this.groundClamp(this.wantPos);
    this.camRate = 5;
    if (snap) this.snap();
  }

  camOverhead(ball: V3, yaw: number, dist: number) {
    const dx = Math.sin(yaw), dz = -Math.cos(yaw);
    const mid = { x: ball.x + dx * dist * 0.55, z: ball.z + dz * dist * 0.55 };
    const h = Math.max(25, dist * 0.9);
    this.wantPos.set(mid.x - dx * dist * 0.25, ball.y + h, mid.z - dz * dist * 0.25);
    this.wantLook.set(mid.x + dx * 2, ball.y, mid.z + dz * 2);
    this.camRate = 3;
  }

  camFollow(ball: V3, vel: V3, rolling: boolean) {
    const hs = Math.hypot(vel.x, vel.z);
    let dx = 0, dz = -1;
    if (hs > 0.5) { dx = vel.x / hs; dz = vel.z / hs; } else {
      const d = this.camLook.clone().sub(this.camPos); d.y = 0; d.normalize(); dx = d.x; dz = d.z;
    }
    const back = rolling ? 7 : 14, up = rolling ? 3 : 5 + Math.max(0, ball.y - (this.course?.height(ball.x, ball.z) ?? 0)) * 0.25;
    this.wantPos.set(ball.x - dx * back, ball.y + up, ball.z - dz * back);
    this.wantLook.set(ball.x + dx * 4, ball.y, ball.z + dz * 4);
    this.groundClamp(this.wantPos, 2);
    this.camRate = rolling ? 2 : 2.6;
  }

  camLookAt(pos: V3, look: V3, rate = 1.5) {
    this.wantPos.set(pos.x, pos.y, pos.z);
    this.wantLook.set(look.x, look.y, look.z);
    this.groundClamp(this.wantPos, 2);
    this.camRate = rate;
  }

  snap() { this.camPos.copy(this.wantPos); this.camLook.copy(this.wantLook); }

  update(dt: number, t: number) {
    const k = 1 - Math.exp(-dt * this.camRate);
    this.camPos.lerp(this.wantPos, k);
    this.camLook.lerp(this.wantLook, k);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);
    // dimensione apparente minima delle palle
    for (const b of this.balls.values()) {
      if (!b.mesh.visible) continue;
      const d = b.mesh.position.distanceTo(this.camera.position);
      b.mesh.scale.setScalar(Math.max(1, (d * 0.0032) / BALL_R));
    }
    this.courseMesh?.update(t);
    if (this.q.shadows) {
      this.shadowTarget.lerp(this.camLook, 0.2);
      const st = this.camPos.clone().lerp(this.camLook, 0.5);
      this.sun.target.position.copy(st);
      this.sun.position.copy(st).add(new THREE.Vector3(-60, 120, 40));
    }
  }

  render() { this.renderer.render(this.scene, this.camera); }
}
