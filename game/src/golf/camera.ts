import * as THREE from 'three';
import type { Course } from './course.ts';

type V3 = { x: number; y: number; z: number };

export class CameraRig {
  course: Course | null = null;
  camera = new THREE.PerspectiveCamera(55, 1, 0.05, 6000);
  readonly camPos = new THREE.Vector3(0, 3, 6);
  readonly camLook = new THREE.Vector3(0, 0, -50);
  private wantPos = new THREE.Vector3(0, 3, 6);
  private wantLook = new THREE.Vector3(0, 0, -50);
  camRate = 4;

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

  updateCamera(dt: number) {
    const k = 1 - Math.exp(-dt * this.camRate);
    this.camPos.lerp(this.wantPos, k);
    this.camLook.lerp(this.wantLook, k);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);
  }
}
